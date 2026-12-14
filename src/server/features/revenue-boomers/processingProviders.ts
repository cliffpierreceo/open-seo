/* eslint-disable max-lines -- Revenue Boomers agency module: processing lanes colocated to keep the fork surface isolated. */
import { z } from "zod";
import type {
  FetchLike,
  ProviderEnv,
  ProviderResult,
} from "./freeDataProviders";

/**
 * Optional data-processing lanes for Revenue Boomers.
 *
 * FreeLLM (freellmProvider.ts) remains the default free lane; these are
 * env-gated upgrades for when a task wants a stronger/faster processor.
 * Own client code only — zero new dependencies, nothing vendored.
 *
 * Lanes:
 * - Jev (TypeSafe direct): structured decisions over a state object.
 *   Cost: $0.042/1M input tokens, output free. Verified 2026-12-07
 *   against https://api.typesafe.ai/v1/systemone. The key must be a
 *   TypeSafe direct key (ts_...); Defapi/OpenRouter keys 401 here.
 * - Groq: OpenAI-compatible chat completions. Free tier is
 *   rate-limited; paid beyond that. Verified live 2026-12-14 via
 *   GroqDocs.
 * - Ergo (no client here): Amazon Ergo is reachable via OpenRouter as
 *   model amazon/ergo-1.0 using the existing OPENROUTER_API_KEY — use
 *   the existing OpenRouter lane instead of adding a client here.
 *
 * Env is passed in by the caller; nothing reads process.env and no key
 * is ever logged or included in an error message. Fetch is injectable
 * for tests. Unconfigured lanes return { configured: false, guidance }
 * instead of throwing (same contract as freeDataProviders.ts).
 */

// ---------------------------------------------------------------------------
// Jev (TypeSafe direct)
// ---------------------------------------------------------------------------

export const JEV_DEFAULT_MODEL = "jev-1.14.0";

const JEV_PROVIDER = "jev";
const JEV_URL = "https://api.typesafe.ai/v1/systemone";
const JEV_MAX_QUESTIONS = 20;
const JEV_MAX_STATE_CHARS = 50_000;
const JEV_MAX_INSTRUCTIONS_CHARS = 2_000;
const JEV_MAX_CRITERIA = 10;

export type JevQuestion = {
  type: string;
  instructions: string;
  criteria?: string[];
};

export type JevResult = { model: string; answers: unknown };

function envValue(env: ProviderEnv, name: string): string | null {
  const value = env[name]?.trim();
  return value ? value : null;
}

/**
 * The Jev response shape is not fully documented in our notes, so
 * answers are treated as passthrough: a loose object, returning the
 * raw `answers` value when present and the whole body otherwise.
 * Do not invent fields beyond that.
 */
const jevResponseSchema = z
  .object({
    model: z.string().nullish(),
    answers: z.unknown().optional(),
  })
  .loose();

/**
 * Ask Jev structured questions about a state object. Question types
 * include "noul" and "score"; for "score", `criteria` is the ordered
 * list of level descriptions. Models: jev-latest / jev-preview,
 * resolved jev-1.14.0 (the default here). Env: JEV_API_KEY (required),
 * JEV_MODEL (optional override; input.model wins over both).
 */
export async function jevDecide(
  input: {
    state: Record<string, unknown>;
    questions: Record<string, JevQuestion>;
    model?: string;
  },
  deps: { env: ProviderEnv; fetchFn: FetchLike },
): Promise<ProviderResult<JevResult>> {
  const failure = (error: string): ProviderResult<JevResult> => ({
    configured: true,
    provider: JEV_PROVIDER,
    ok: false,
    error,
  });

  const apiKey = envValue(deps.env, "JEV_API_KEY");
  if (!apiKey) {
    return {
      configured: false,
      provider: JEV_PROVIDER,
      guidance:
        "Set JEV_API_KEY to a TypeSafe direct key (ts_... from api.typesafe.ai) to enable Jev decisions; Defapi/OpenRouter keys do not work here. Optionally set JEV_MODEL.",
    };
  }

  const questions = Object.entries(input.questions ?? {});
  if (questions.length === 0) {
    return failure("Jev requires at least one question");
  }
  if (questions.length > JEV_MAX_QUESTIONS) {
    return failure(`Jev accepts at most ${JEV_MAX_QUESTIONS} questions`);
  }
  for (const [id, question] of questions) {
    if (!question?.type?.trim() || !question.instructions?.trim()) {
      return failure(`Jev question "${id}" requires a type and instructions`);
    }
    if (question.instructions.length > JEV_MAX_INSTRUCTIONS_CHARS) {
      return failure(
        `Jev question "${id}" instructions must be at most ${JEV_MAX_INSTRUCTIONS_CHARS} characters`,
      );
    }
    if (
      question.criteria !== undefined &&
      question.criteria.length > JEV_MAX_CRITERIA
    ) {
      return failure(
        `Jev question "${id}" criteria must have at most ${JEV_MAX_CRITERIA} entries`,
      );
    }
  }

  let stateJson: string;
  try {
    stateJson = JSON.stringify(input.state ?? {});
  } catch {
    return failure("Jev state must be JSON-serializable");
  }
  if (stateJson.length > JEV_MAX_STATE_CHARS) {
    return failure(
      `Jev state must serialize to at most ${JEV_MAX_STATE_CHARS} characters`,
    );
  }

  const model =
    input.model?.trim() || envValue(deps.env, "JEV_MODEL") || JEV_DEFAULT_MODEL;

  let json: unknown;
  try {
    const response = await deps.fetchFn(JEV_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        state: input.state,
        questions: input.questions,
      }),
    });
    if (!response.ok) {
      // Status only — never surface the response body or the key.
      return failure(`Jev request failed with HTTP ${response.status}`);
    }
    json = await response.json();
  } catch {
    return failure("Jev request failed (network error)");
  }

  const parsed = jevResponseSchema.safeParse(json);
  if (!parsed.success) {
    return failure("Jev response did not match the expected shape");
  }
  return {
    configured: true,
    provider: JEV_PROVIDER,
    ok: true,
    data: {
      model: parsed.data.model?.trim() ? parsed.data.model : model,
      answers: "answers" in parsed.data ? parsed.data.answers : parsed.data,
    },
  };
}

// ---------------------------------------------------------------------------
// Groq (OpenAI-compatible chat completions)
// ---------------------------------------------------------------------------

export const GROQ_DEFAULT_BASE_URL = "https://api.groq.com/openai/v1";
export const GROQ_MAX_TOKENS = 2000;

const GROQ_PROVIDER = "groq";
// VERIFY: Groq models rotate — check the current model list at
// console.groq.com/docs/models before relying on this default.
const GROQ_DEFAULT_MODEL = "llama-3.3-70b-versatile";
const GROQ_DEFAULT_MAX_TOKENS = 512;
const GROQ_MAX_PROMPT_CHARS = 20_000;
const GROQ_MAX_SYSTEM_CHARS = 4_000;

export type GroqResult = {
  model: string;
  text: string;
  usage: {
    promptTokens: number | null;
    completionTokens: number | null;
    totalTokens: number | null;
  } | null;
};

function clampGroqMaxTokens(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return GROQ_DEFAULT_MAX_TOKENS;
  }
  return Math.min(GROQ_MAX_TOKENS, Math.max(1, Math.floor(value)));
}

const groqContentPartSchema = z.union([
  z.string(),
  z
    .object({
      type: z.string().nullish(),
      text: z.string(),
    })
    .loose(),
]);

const groqChatResponseSchema = z
  .object({
    model: z.string().nullish(),
    choices: z.array(
      z
        .object({
          message: z
            .object({
              content: z.union([z.string(), z.array(groqContentPartSchema)]),
            })
            .loose(),
        })
        .loose(),
    ),
    usage: z
      .object({
        prompt_tokens: z.number().nullish(),
        completion_tokens: z.number().nullish(),
        total_tokens: z.number().nullish(),
      })
      .loose()
      .nullish(),
  })
  .loose();

type GroqChatContent = z.infer<
  typeof groqChatResponseSchema
>["choices"][number]["message"]["content"];

/**
 * String content passes through; an array of simple text parts is
 * joined. Anything else (e.g. a non-text part) is a shape failure
 * rather than silently dropping content.
 */
function groqContentToText(content: GroqChatContent): string | null {
  if (typeof content === "string") return content;
  const parts: string[] = [];
  for (const part of content) {
    if (typeof part === "string") {
      parts.push(part);
    } else if (
      part.type == null ||
      part.type === "text" ||
      part.type === "output_text"
    ) {
      parts.push(part.text);
    } else {
      return null;
    }
  }
  return parts.join("");
}

/**
 * Groq chat completion. Env: GROQ_API_KEY (required), GROQ_MODEL and
 * GROQ_BASE_URL (optional overrides; input.model wins over GROQ_MODEL).
 */
export async function groqChat(
  input: {
    system?: string;
    prompt: string;
    maxTokens?: number;
    model?: string;
  },
  deps: { env: ProviderEnv; fetchFn: FetchLike },
): Promise<ProviderResult<GroqResult>> {
  const failure = (error: string): ProviderResult<GroqResult> => ({
    configured: true,
    provider: GROQ_PROVIDER,
    ok: false,
    error,
  });

  const apiKey = envValue(deps.env, "GROQ_API_KEY");
  if (!apiKey) {
    return {
      configured: false,
      provider: GROQ_PROVIDER,
      guidance:
        "Set GROQ_API_KEY to enable Groq chat completions. Optionally set GROQ_MODEL and GROQ_BASE_URL.",
    };
  }
  if (!input.prompt?.trim()) {
    return failure("Groq prompt is required");
  }
  if (input.prompt.length > GROQ_MAX_PROMPT_CHARS) {
    return failure(
      `Groq prompt must be at most ${GROQ_MAX_PROMPT_CHARS} characters`,
    );
  }
  if (
    input.system !== undefined &&
    input.system.length > GROQ_MAX_SYSTEM_CHARS
  ) {
    return failure(
      `Groq system prompt must be at most ${GROQ_MAX_SYSTEM_CHARS} characters`,
    );
  }

  const baseUrl = (
    envValue(deps.env, "GROQ_BASE_URL") ?? GROQ_DEFAULT_BASE_URL
  ).replace(/\/+$/, "");
  const model =
    input.model?.trim() ||
    envValue(deps.env, "GROQ_MODEL") ||
    GROQ_DEFAULT_MODEL;
  const messages = [
    ...(input.system?.trim()
      ? [{ role: "system", content: input.system }]
      : []),
    { role: "user", content: input.prompt },
  ];

  let json: unknown;
  try {
    const response = await deps.fetchFn(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages,
        max_tokens: clampGroqMaxTokens(input.maxTokens),
      }),
    });
    if (!response.ok) {
      // Status only — never surface the response body or the key.
      return failure(`Groq request failed with HTTP ${response.status}`);
    }
    json = await response.json();
  } catch {
    return failure("Groq request failed (network or invalid base URL)");
  }

  const parsed = groqChatResponseSchema.safeParse(json);
  if (!parsed.success || parsed.data.choices.length === 0) {
    return failure("Groq response did not match the expected shape");
  }
  const text = groqContentToText(parsed.data.choices[0].message.content);
  if (text === null) {
    return failure("Groq response did not match the expected shape");
  }
  const usage = parsed.data.usage;
  return {
    configured: true,
    provider: GROQ_PROVIDER,
    ok: true,
    data: {
      model: parsed.data.model?.trim() ? parsed.data.model : model,
      text,
      usage: usage
        ? {
            promptTokens: usage.prompt_tokens ?? null,
            completionTokens: usage.completion_tokens ?? null,
            totalTokens: usage.total_tokens ?? null,
          }
        : null,
    },
  };
}

// ---------------------------------------------------------------------------
// OpenRouter lanes: Ergo (big-context) and Claude (quality) — separate keys
// ---------------------------------------------------------------------------

/**
 * Two separate OpenRouter keys/lanes (Cliff, 2026-12-14) so spend and
 * rate limits never mix:
 * - ergo: OPENROUTER_API_KEY, model amazon/ergo-1.0 (OPENROUTER_MODEL
 *   overrides). Big-context lane: prompt cap 100k chars, max 4000 tokens.
 * - shared: OPENROUTER_SHARED_API_KEY — Muse plus every other/free
 *   OpenRouter model (Cliff, 2026-12-14; NOT Claude-only). Model is
 *   per-call, else OPENROUTER_SHARED_MODEL, else the
 *   ~anthropic/claude-sonnet-latest alias (verified on OpenRouter docs
 *   2026-11-20: ~-prefixed slugs always resolve to the newest model in
 *   the family). Prompt cap 50k chars, max 2000 tokens.
 * Both are paid OpenRouter usage; FreeLLM stays the default free lane.
 */
export type OpenRouterLane = "ergo" | "shared";
export const ERGO_DEFAULT_MODEL = "amazon/ergo-1.0";
export const SHARED_DEFAULT_MODEL = "~anthropic/claude-sonnet-latest";
export const OPENROUTER_DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";

const OPENROUTER_LANES = {
  ergo: {
    provider: "openrouter-ergo",
    keyEnv: "OPENROUTER_API_KEY",
    modelEnv: "OPENROUTER_MODEL",
    defaultModel: ERGO_DEFAULT_MODEL,
    maxPromptChars: 100_000,
    maxTokensCap: 4000,
    guidance:
      "Set OPENROUTER_API_KEY (the Ergo lane key) to enable Ergo via OpenRouter.",
  },
  shared: {
    provider: "openrouter-shared",
    keyEnv: "OPENROUTER_SHARED_API_KEY",
    modelEnv: "OPENROUTER_SHARED_MODEL",
    defaultModel: SHARED_DEFAULT_MODEL,
    maxPromptChars: 50_000,
    maxTokensCap: 2000,
    guidance:
      "Set OPENROUTER_SHARED_API_KEY (separate from the Ergo-only OPENROUTER_API_KEY) to enable Muse and other/free OpenRouter models.",
  },
} as const;

export type OpenRouterLaneResult = GroqResult & { lane: OpenRouterLane };

export async function openRouterLaneChat(
  lane: OpenRouterLane,
  input: {
    system?: string;
    prompt: string;
    maxTokens?: number;
    model?: string;
  },
  deps: { env: ProviderEnv; fetchFn: FetchLike },
): Promise<ProviderResult<OpenRouterLaneResult>> {
  const config = OPENROUTER_LANES[lane];
  const failure = (error: string): ProviderResult<OpenRouterLaneResult> => ({
    configured: true,
    provider: config.provider,
    ok: false,
    error,
  });
  const apiKey = envValue(deps.env, config.keyEnv);
  if (!apiKey) {
    return {
      configured: false,
      provider: config.provider,
      guidance: config.guidance,
    };
  }
  if (!input.prompt?.trim()) return failure(`${lane} prompt is required`);
  if (input.prompt.length > config.maxPromptChars) {
    return failure(
      `${lane} prompt must be at most ${config.maxPromptChars} characters`,
    );
  }
  if (
    input.system !== undefined &&
    input.system.length > GROQ_MAX_SYSTEM_CHARS
  ) {
    return failure(
      `${lane} system prompt must be at most ${GROQ_MAX_SYSTEM_CHARS} characters`,
    );
  }
  const baseUrl = (
    envValue(deps.env, "OPENROUTER_BASE_URL") ?? OPENROUTER_DEFAULT_BASE_URL
  ).replace(/\/+$/, "");
  const model =
    input.model?.trim() ||
    envValue(deps.env, config.modelEnv) ||
    config.defaultModel;
  const maxTokens =
    input.maxTokens === undefined || !Number.isFinite(input.maxTokens)
      ? 512
      : Math.min(config.maxTokensCap, Math.max(1, Math.floor(input.maxTokens)));
  const messages = [
    ...(input.system?.trim()
      ? [{ role: "system", content: input.system }]
      : []),
    { role: "user", content: input.prompt },
  ];
  let json: unknown;
  try {
    const response = await deps.fetchFn(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ model, messages, max_tokens: maxTokens }),
    });
    if (!response.ok) {
      return failure(
        `OpenRouter (${lane}) request failed with HTTP ${response.status}`,
      );
    }
    json = await response.json();
  } catch {
    return failure(
      `OpenRouter (${lane}) request failed (network or invalid base URL)`,
    );
  }
  const parsed = groqChatResponseSchema.safeParse(json);
  if (!parsed.success || parsed.data.choices.length === 0) {
    return failure(
      `OpenRouter (${lane}) response did not match the expected shape`,
    );
  }
  const text = groqContentToText(parsed.data.choices[0].message.content);
  if (text === null) {
    return failure(
      `OpenRouter (${lane}) response did not match the expected shape`,
    );
  }
  const usage = parsed.data.usage;
  return {
    configured: true,
    provider: config.provider,
    ok: true,
    data: {
      lane,
      model: parsed.data.model?.trim() ? parsed.data.model : model,
      text,
      usage: usage
        ? {
            promptTokens: usage.prompt_tokens ?? null,
            completionTokens: usage.completion_tokens ?? null,
            totalTokens: usage.total_tokens ?? null,
          }
        : null,
    },
  };
}
