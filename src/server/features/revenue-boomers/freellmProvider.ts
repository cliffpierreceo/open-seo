import { z } from "zod";
import type {
  FetchLike,
  ProviderEnv,
  ProviderResult,
} from "./freeDataProviders";

/**
 * FreeLLM client — Revenue Boomers internal tooling.
 *
 * FreeLLMAPI is Cliff's own free-token LLM gateway (OpenAI-compatible),
 * used here as the free LLM for cheap text tasks: summarizing audits,
 * labeling clusters, and drafting briefs. This file is our own HTTP
 * client only — zero new dependencies, nothing vendored.
 *
 * Commercial note: this talks to Cliff's own instance
 * (https://freellm.allstarfeed.com by default), not a third-party
 * resale of someone else's service.
 *
 * Env (passed in by the caller; nothing reads process.env):
 * - FREELLM_API_KEY (required; Cliff pastes it in Coolify — the cloud
 *   key from freellm.allstarfeed.com, which differs from the desktop
 *   key). The key is never logged or included in an error message.
 * - FREELLM_BASE_URL (optional, default
 *   https://freellm.allstarfeed.com/v1).
 * - FREELLM_MODEL (optional, default "free").
 *
 * Fetch is injectable for tests. Unconfigured returns guidance instead
 * of throwing (same contract as freeDataProviders.ts).
 */

export const FREELLM_DEFAULT_BASE_URL = "https://freellm.allstarfeed.com/v1";
export const FREELLM_DEFAULT_MODEL = "free";
export const FREELLM_MAX_TOKENS = 2000;

const PROVIDER = "freellm";
const DEFAULT_MAX_TOKENS = 512;
const MAX_PROMPT_CHARS = 20_000;
const MAX_SYSTEM_CHARS = 4_000;

export type FreeLlmResult = {
  model: string;
  text: string;
  usage: {
    promptTokens: number | null;
    completionTokens: number | null;
    totalTokens: number | null;
  } | null;
};

function envValue(env: ProviderEnv, name: string): string | null {
  const value = env[name]?.trim();
  return value ? value : null;
}

function failure(error: string): ProviderResult<FreeLlmResult> {
  return { configured: true, provider: PROVIDER, ok: false, error };
}

function clampMaxTokens(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return DEFAULT_MAX_TOKENS;
  }
  return Math.min(FREELLM_MAX_TOKENS, Math.max(1, Math.floor(value)));
}

const contentPartSchema = z.union([
  z.string(),
  z
    .object({
      type: z.string().nullish(),
      text: z.string(),
    })
    .loose(),
]);

const chatResponseSchema = z
  .object({
    model: z.string().nullish(),
    choices: z.array(
      z
        .object({
          message: z
            .object({
              content: z.union([z.string(), z.array(contentPartSchema)]),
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

type ChatContent = z.infer<
  typeof chatResponseSchema
>["choices"][number]["message"]["content"];

/**
 * String content passes through; an array of simple text parts is
 * joined. Anything else (e.g. a non-text part) is a shape failure
 * rather than silently dropping content.
 */
function contentToText(content: ChatContent): string | null {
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

export async function freeLlmChat(
  input: { system?: string; prompt: string; maxTokens?: number },
  deps: { env: ProviderEnv; fetchFn: FetchLike },
): Promise<ProviderResult<FreeLlmResult>> {
  const apiKey = envValue(deps.env, "FREELLM_API_KEY");
  if (!apiKey) {
    return {
      configured: false,
      provider: PROVIDER,
      guidance:
        "Set FREELLM_API_KEY in Coolify to enable FreeLLM (use the cloud key from freellm.allstarfeed.com; the desktop key differs). Optionally set FREELLM_BASE_URL and FREELLM_MODEL.",
    };
  }
  if (!input.prompt?.trim()) {
    return failure("FreeLLM prompt is required");
  }
  if (input.prompt.length > MAX_PROMPT_CHARS) {
    return failure(
      `FreeLLM prompt must be at most ${MAX_PROMPT_CHARS} characters`,
    );
  }
  if (input.system !== undefined && input.system.length > MAX_SYSTEM_CHARS) {
    return failure(
      `FreeLLM system prompt must be at most ${MAX_SYSTEM_CHARS} characters`,
    );
  }

  const baseUrl = (
    envValue(deps.env, "FREELLM_BASE_URL") ?? FREELLM_DEFAULT_BASE_URL
  ).replace(/\/+$/, "");
  const model = envValue(deps.env, "FREELLM_MODEL") ?? FREELLM_DEFAULT_MODEL;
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
        max_tokens: clampMaxTokens(input.maxTokens),
      }),
    });
    if (!response.ok) {
      // Status only — never surface the response body or the key.
      return failure(`FreeLLM request failed with HTTP ${response.status}`);
    }
    json = await response.json();
  } catch {
    return failure("FreeLLM request failed (network or invalid base URL)");
  }

  const parsed = chatResponseSchema.safeParse(json);
  if (!parsed.success || parsed.data.choices.length === 0) {
    return failure("FreeLLM response did not match the expected shape");
  }
  const text = contentToText(parsed.data.choices[0].message.content);
  if (text === null) {
    return failure("FreeLLM response did not match the expected shape");
  }
  const usage = parsed.data.usage;
  return {
    configured: true,
    provider: PROVIDER,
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
