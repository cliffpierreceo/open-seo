// Question Miner providers (Revenue Boomers): DataForSEO People Also Ask
// mining with Serper as fallback. Server-only.
//
// Credentials arrive as config parameters from the caller (env reading and
// secret storage belong to the wiring layer). Nothing here logs a key, and a
// missing key returns a { configured: false } result instead of throwing, so
// the UI can show a "connect a provider" state. Fetch is injectable for tests.
//
// DataForSEO pricing (verified 2026-12-14, dataforseo.com): Google Organic
// SERP Advanced standard queue $0.0006/SERP, live $0.002/SERP;
// people_also_ask_click_depth 1-4 adds $0.00015 per click, refunded when
// Google returns fewer clicks than requested.

import { z } from "zod";
import type { MinedQuestion } from "@/shared/revenue-boomers/question-miner";
import { dedupeQuestions } from "@/shared/revenue-boomers/question-miner";

export const DATAFORSEO_STANDARD_QUEUE_USD = 0.0006;
export const DATAFORSEO_LIVE_USD = 0.002;
export const DATAFORSEO_PAA_CLICK_USD = 0.00015;
export const MAX_PAA_CLICK_DEPTH = 4;

export type SerpQueue = "standard" | "live";

/** Minimal fetch surface so tests inject a fake without a DOM lib type. */
export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

export interface QuestionMinerProviderConfig {
  dataForSeoLogin?: string;
  dataForSeoPassword?: string;
  serperApiKey?: string;
  fetchFn?: FetchLike;
}

export type ProviderResult =
  | { configured: false; provider: "dataforseo" | "serper"; reason: string }
  | {
      configured: true;
      provider: "dataforseo" | "serper";
      questions: MinedQuestion[];
      /** Organic URLs per seed, for SERP-overlap clustering / competitor checks. */
      organicUrlsBySeed: Record<string, string[]>;
      estimatedCostUsd: number;
    };

export interface MineOptions {
  /** DataForSEO location_code; 2840 = United States. */
  locationCode?: number;
  languageCode?: string;
  device?: "desktop" | "mobile";
  queue?: SerpQueue;
  /** 0 = don't expand PAA boxes; 1-4 = click depth (DataForSEO only). */
  peopleAlsoAskClickDepth?: number;
  /** Serper country/language codes. */
  gl?: string;
  hl?: string;
}

// ---------------------------------------------------------------------------
// Cost estimation
// ---------------------------------------------------------------------------

export interface MiningCostEstimate {
  seedCount: number;
  queue: SerpQueue;
  peopleAlsoAskClickDepth: number;
  perSeedUsd: number;
  totalUsd: number;
}

/**
 * Worst-case cost of a DataForSEO mining run: one SERP per seed plus the
 * click-depth surcharge per seed. Actual cost is lower when Google returns
 * fewer PAA clicks than requested (the difference is refunded).
 */
export function estimateMiningCost(input: {
  seedCount: number;
  queue?: SerpQueue;
  peopleAlsoAskClickDepth?: number;
}): MiningCostEstimate {
  const queue = input.queue ?? "standard";
  const clickDepth = clampClickDepth(input.peopleAlsoAskClickDepth ?? 0);
  const base =
    queue === "live" ? DATAFORSEO_LIVE_USD : DATAFORSEO_STANDARD_QUEUE_USD;
  const perSeedUsd = base + clickDepth * DATAFORSEO_PAA_CLICK_USD;
  return {
    seedCount: input.seedCount,
    queue,
    peopleAlsoAskClickDepth: clickDepth,
    perSeedUsd,
    totalUsd: perSeedUsd * input.seedCount,
  };
}

function clampClickDepth(depth: number): number {
  if (!Number.isFinite(depth) || depth <= 0) return 0;
  return Math.min(MAX_PAA_CLICK_DEPTH, Math.floor(depth));
}

// ---------------------------------------------------------------------------
// DataForSEO: request builder + response parser
// ---------------------------------------------------------------------------

export interface BuiltRequest {
  url: string;
  method: "POST";
  /** Headers minus auth — credentials are attached at send time, never built into a loggable object. */
  headers: Record<string, string>;
  body: unknown;
}

/**
 * Build a Google Organic SERP Advanced request for the given seeds. The
 * standard queue posts tasks (task_post; collect later via task_get), the
 * live queue returns results inline. Item shape on the way back matches
 * src/server/mcp/tools/get-serp-results.ts: a people_also_ask item whose
 * nested items carry title + expanded_element answers.
 */
export function buildDataForSeoRequest(
  seeds: string[],
  options: MineOptions = {},
): BuiltRequest {
  const queue = options.queue ?? "standard";
  const clickDepth = clampClickDepth(options.peopleAlsoAskClickDepth ?? 2);
  const device = options.device ?? "desktop";
  return {
    url:
      queue === "live"
        ? "https://api.dataforseo.com/v3/serp/google/organic/live/advanced"
        : "https://api.dataforseo.com/v3/serp/google/organic/task_post",
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: seeds.map((seed) => ({
      keyword: seed,
      location_code: options.locationCode ?? 2840,
      language_code: options.languageCode ?? "en",
      device,
      os: device === "desktop" ? "windows" : "android",
      depth: 10,
      ...(clickDepth > 0 && { people_also_ask_click_depth: clickDepth }),
    })),
  };
}

const dataForSeoItemSchema: z.ZodType<DataForSeoItem> = z.lazy(() =>
  z.object({
    type: z.string().nullish(),
    title: z.string().nullish(),
    url: z.string().nullish(),
    description: z.string().nullish(),
    items: z.array(dataForSeoItemSchema).nullish(),
    expanded_element: z.array(dataForSeoItemSchema).nullish(),
  }),
);

interface DataForSeoItem {
  type?: string | null;
  title?: string | null;
  url?: string | null;
  description?: string | null;
  items?: DataForSeoItem[] | null;
  expanded_element?: DataForSeoItem[] | null;
}

const dataForSeoResponseSchema = z.object({
  status_code: z.number().nullish(),
  status_message: z.string().nullish(),
  tasks: z
    .array(
      z.object({
        status_code: z.number().nullish(),
        status_message: z.string().nullish(),
        data: z.object({ keyword: z.string().nullish() }).nullish(),
        result: z
          .array(z.object({ items: z.array(dataForSeoItemSchema).nullish() }))
          .nullish(),
      }),
    )
    .nullish(),
});

export interface ParsedSerp {
  questions: MinedQuestion[];
  organicUrls: string[];
}

/**
 * Extract PAA + related-search questions from one DataForSEO SERP item list.
 * With click depth > 1, expanded elements nest further people_also_ask boxes,
 * so the walk is recursive. An expanded element only carries url/description
 * when Google shows the answer on the page (AI-overview elements don't).
 */
export function parseDataForSeoItems(items: unknown, seed: string): ParsedSerp {
  const parsed = z.array(dataForSeoItemSchema).safeParse(items);
  const questions: MinedQuestion[] = [];
  const organicUrls: string[] = [];
  if (!parsed.success) return { questions, organicUrls };

  const walkPaa = (nodes: DataForSeoItem[]) => {
    for (const node of nodes) {
      if (node.title?.trim()) {
        const answer = node.expanded_element?.find(
          (element) => element.description || element.url,
        );
        questions.push({
          question: node.title.trim(),
          source: "paa",
          seed,
          ...(answer?.description && { answerSnippet: answer.description }),
          ...(answer?.url && { url: answer.url }),
        });
      }
      for (const element of node.expanded_element ?? []) {
        if (element.type === "people_also_ask" && element.items) {
          walkPaa(element.items);
        }
      }
      if (node.type === "people_also_ask" && node.items) walkPaa(node.items);
    }
  };

  for (const item of parsed.data) {
    if (item.type === "people_also_ask" && item.items) {
      walkPaa(item.items);
    } else if (item.type === "related_searches" && item.items) {
      for (const related of item.items) {
        if (related.title?.trim()) {
          questions.push({
            question: related.title.trim(),
            source: "related",
            seed,
          });
        }
      }
    } else if (item.type === "organic" && item.url) {
      organicUrls.push(item.url);
    }
  }
  return { questions: dedupeQuestions(questions), organicUrls };
}

/** Parse a full DataForSEO envelope (live response or task_get result). */
export function parseDataForSeoResponse(
  payload: unknown,
  fallbackSeeds: string[] = [],
): { questions: MinedQuestion[]; organicUrlsBySeed: Record<string, string[]> } {
  const parsed = dataForSeoResponseSchema.safeParse(payload);
  const questions: MinedQuestion[] = [];
  const organicUrlsBySeed: Record<string, string[]> = {};
  if (!parsed.success) return { questions, organicUrlsBySeed };

  (parsed.data.tasks ?? []).forEach((task, index) => {
    const seed = task.data?.keyword ?? fallbackSeeds[index] ?? "";
    for (const result of task.result ?? []) {
      const serp = parseDataForSeoItems(result.items ?? [], seed);
      questions.push(...serp.questions);
      if (seed) organicUrlsBySeed[seed] = serp.organicUrls;
    }
  });
  return { questions: dedupeQuestions(questions), organicUrlsBySeed };
}

// ---------------------------------------------------------------------------
// Serper: request builder + response parser (fallback provider)
// ---------------------------------------------------------------------------

export function buildSerperRequest(
  seed: string,
  options: MineOptions = {},
): BuiltRequest {
  return {
    url: "https://google.serper.dev/search",
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: {
      q: seed,
      gl: options.gl ?? "us",
      hl: options.hl ?? options.languageCode ?? "en",
      num: 10,
    },
  };
}

const serperResponseSchema = z.object({
  peopleAlsoAsk: z
    .array(
      z.object({
        question: z.string().nullish(),
        snippet: z.string().nullish(),
        title: z.string().nullish(),
        link: z.string().nullish(),
      }),
    )
    .nullish(),
  relatedSearches: z.array(z.object({ query: z.string().nullish() })).nullish(),
  organic: z.array(z.object({ link: z.string().nullish() })).nullish(),
});

export function parseSerperResponse(
  payload: unknown,
  seed: string,
): ParsedSerp {
  const parsed = serperResponseSchema.safeParse(payload);
  if (!parsed.success) return { questions: [], organicUrls: [] };
  const questions: MinedQuestion[] = [];
  for (const entry of parsed.data.peopleAlsoAsk ?? []) {
    if (!entry.question?.trim()) continue;
    questions.push({
      question: entry.question.trim(),
      source: "paa",
      seed,
      ...(entry.snippet && { answerSnippet: entry.snippet }),
      ...(entry.link && { url: entry.link }),
    });
  }
  for (const entry of parsed.data.relatedSearches ?? []) {
    if (!entry.query?.trim()) continue;
    questions.push({ question: entry.query.trim(), source: "related", seed });
  }
  return {
    questions: dedupeQuestions(questions),
    organicUrls: (parsed.data.organic ?? [])
      .map((entry) => entry.link)
      .filter((link): link is string => Boolean(link)),
  };
}

// ---------------------------------------------------------------------------
// Fetch entry points (env-gated, graceful when unconfigured)
// ---------------------------------------------------------------------------

const defaultFetch: FetchLike = (url, init) => fetch(url, init);

/**
 * Mine PAA questions for seeds via DataForSEO. Live queue returns questions
 * inline; standard queue posts tasks and returns no questions yet (collect
 * with parseDataForSeoResponse on the task_get payload) — the estimated cost
 * is reported either way so spend is visible before results land.
 */
export async function mineWithDataForSeo(
  config: QuestionMinerProviderConfig,
  seeds: string[],
  options: MineOptions = {},
): Promise<ProviderResult> {
  if (!config.dataForSeoLogin || !config.dataForSeoPassword) {
    return {
      configured: false,
      provider: "dataforseo",
      reason: "DataForSEO login/password not configured.",
    };
  }
  const request = buildDataForSeoRequest(seeds, options);
  const response = await (config.fetchFn ?? defaultFetch)(request.url, {
    method: request.method,
    headers: {
      ...request.headers,
      Authorization: `Basic ${btoa(`${config.dataForSeoLogin}:${config.dataForSeoPassword}`)}`,
    },
    body: JSON.stringify(request.body),
  });
  if (!response.ok) {
    throw new Error(`DataForSEO request failed with HTTP ${response.status}.`);
  }
  const payload: unknown = await response.json();
  const { questions, organicUrlsBySeed } = parseDataForSeoResponse(
    payload,
    seeds,
  );
  return {
    configured: true,
    provider: "dataforseo",
    questions,
    organicUrlsBySeed,
    estimatedCostUsd: estimateMiningCost({
      seedCount: seeds.length,
      queue: options.queue,
      peopleAlsoAskClickDepth: options.peopleAlsoAskClickDepth ?? 2,
    }).totalUsd,
  };
}

/** Mine PAA questions for seeds via Serper, one search per seed. */
export async function mineWithSerper(
  config: QuestionMinerProviderConfig,
  seeds: string[],
  options: MineOptions = {},
): Promise<ProviderResult> {
  if (!config.serperApiKey) {
    return {
      configured: false,
      provider: "serper",
      reason: "Serper API key not configured.",
    };
  }
  const fetchFn = config.fetchFn ?? defaultFetch;
  const questions: MinedQuestion[] = [];
  const organicUrlsBySeed: Record<string, string[]> = {};
  for (const seed of seeds) {
    const request = buildSerperRequest(seed, options);
    const response = await fetchFn(request.url, {
      method: request.method,
      headers: { ...request.headers, "X-API-KEY": config.serperApiKey },
      body: JSON.stringify(request.body),
    });
    if (!response.ok) {
      throw new Error(`Serper request failed with HTTP ${response.status}.`);
    }
    const serp = parseSerperResponse(await response.json(), seed);
    questions.push(...serp.questions);
    organicUrlsBySeed[seed] = serp.organicUrls;
  }
  return {
    configured: true,
    provider: "serper",
    questions: dedupeQuestions(questions),
    organicUrlsBySeed,
    // Serper bills in credits, not per-SERP USD; report 0 rather than invent a price.
    estimatedCostUsd: 0,
  };
}
