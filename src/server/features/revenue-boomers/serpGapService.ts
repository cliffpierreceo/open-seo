import { getOptionalEnvValue } from "@/server/lib/runtime-env";
import {
  analyzeSerpGap,
  extractPageProfile,
  type PageProfile,
  type SerpGapAnalysis,
} from "@/shared/revenue-boomers/serp-gap";
import { scrapeUrlWithFirecrawl } from "./firecrawlProvider";
import type { FetchLike, ProviderEnv } from "./freeDataProviders";
import { freeLlmChat } from "./freellmProvider";
import { groqChat, openRouterLaneChat } from "./processingProviders";
import {
  estimateMiningCost,
  mineWithDataForSeo,
  mineWithSerper,
  type FetchLike as QuestionMinerFetchLike,
} from "./questionMinerProviders";

/**
 * SERP Top-10 Content Gap Optimizer (Revenue Boomers): fetch the live
 * top-10 for a keyword, scrape the ranking competitor pages plus our
 * page with Firecrawl, and diff our page against the competitor
 * consensus (shared serp-gap logic). An optional FreeLLM pass adds a
 * prioritized synthesis on top of the deterministic brief.
 *
 * Cost shape, capped hard: one SERP lookup (DataForSEO live $0.002, or
 * 1 Serper credit) + at most SERP_GAP_MAX_PAGES competitor scrapes and
 * 1 scrape of our page (1 Firecrawl credit each). Missing keys return
 * { configured: false } with the estimate and whatever SERP URLs were
 * already fetched, so the caller can show the credit cost before any
 * scrape spend. No key value is ever returned or logged.
 */

export const SERP_GAP_MAX_PAGES = 10;

export interface SerpGapCostEstimate {
  serpProvider: "dataforseo" | "serper";
  serpUsd: number;
  firecrawlCredits: number;
  note: string;
}

export interface SerpGapRunInput {
  keyword: string;
  ourUrl: string;
  maxPages?: number;
  provider?: "auto" | "dataforseo" | "serper";
  consensusThreshold?: number;
  useLlm?: boolean;
  /** Synthesis lane: freellm (default, free), groq (speed), ergo
   * (big-context, Ergo-only OpenRouter key), shared (Claude + other/free
   * models on the shared OpenRouter key). */
  lane?: "freellm" | "groq" | "ergo" | "shared";
}

type SerpProvider = "dataforseo" | "serper";
type RequestedProvider = SerpProvider | "auto";

const defaultFetch: FetchLike = (url, init) => fetch(url, init);

function clampMaxPages(maxPages: number | undefined): number {
  if (maxPages === undefined || !Number.isFinite(maxPages)) {
    return SERP_GAP_MAX_PAGES;
  }
  return Math.min(SERP_GAP_MAX_PAGES, Math.max(1, Math.floor(maxPages)));
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function estimateSerpGapCost(input: {
  maxPages?: number;
  provider?: SerpProvider;
}): SerpGapCostEstimate {
  const serpProvider = input.provider ?? "dataforseo";
  const pages = clampMaxPages(input.maxPages);
  const firecrawlCredits = pages + 1;
  const serpUsd =
    serpProvider === "dataforseo"
      ? estimateMiningCost({
          seedCount: 1,
          queue: "live",
          peopleAlsoAskClickDepth: 0,
        }).totalUsd
      : 0;
  const serpNote =
    serpProvider === "dataforseo"
      ? `SERP lookup is one DataForSEO live SERP ($${serpUsd.toFixed(3)}).`
      : "SERP lookup is 1 Serper credit ($0 USD).";
  return {
    serpProvider,
    serpUsd,
    firecrawlCredits,
    note: `${serpNote} Scraping is capped at ${plural(pages, "competitor page")} + your page = ${firecrawlCredits} Firecrawl credits (1 credit/page, hard cap ${SERP_GAP_MAX_PAGES} competitors).`,
  };
}

async function resolveEnv(
  depsEnv: ProviderEnv | undefined,
): Promise<ProviderEnv> {
  if (depsEnv) return depsEnv;
  const names = [
    "DATAFORSEO_API_KEY",
    "SERPER_API_KEY",
    "FIRECRAWL_API_KEY",
    "FIRECRAWL_BASE_URL",
    "FREELLM_API_KEY",
    "FREELLM_BASE_URL",
    "FREELLM_MODEL",
    "GROQ_API_KEY",
    "GROQ_MODEL",
    "GROQ_BASE_URL",
    "OPENROUTER_API_KEY",
    "OPENROUTER_MODEL",
    "OPENROUTER_BASE_URL",
    "OPENROUTER_SHARED_API_KEY",
    "OPENROUTER_SHARED_MODEL",
  ] as const;
  const values = await Promise.all(
    names.map((name) => getOptionalEnvValue(name)),
  );
  const env: ProviderEnv = {};
  names.forEach((name, index) => {
    env[name] = values[index];
  });
  return env;
}

/** DATAFORSEO_API_KEY is base64 "login:password" (same decode as agencyToolsService). */
function dataForSeoCredentials(env: ProviderEnv): {
  login?: string;
  password?: string;
} {
  const key = env.DATAFORSEO_API_KEY?.trim();
  if (!key) return {};
  try {
    const decoded = atob(key);
    const sep = decoded.indexOf(":");
    if (sep > 0) {
      return {
        login: decoded.slice(0, sep),
        password: decoded.slice(sep + 1),
      };
    }
  } catch {
    // Malformed key: treat as not configured rather than failing the run.
  }
  return {};
}

function hostnameOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

function pickSerpProvider(
  requested: RequestedProvider,
  dataForSeoConfigured: boolean,
  serperConfigured: boolean,
): SerpProvider | null {
  if (requested === "dataforseo") {
    return dataForSeoConfigured ? "dataforseo" : null;
  }
  if (requested === "serper") return serperConfigured ? "serper" : null;
  if (dataForSeoConfigured) return "dataforseo";
  return serperConfigured ? "serper" : null;
}

function noSerpProviderReason(requested: RequestedProvider): string {
  if (requested === "dataforseo") {
    return 'Set DATAFORSEO_API_KEY (base64 login:password) to fetch the SERP, or use provider "auto"/"serper" with SERPER_API_KEY.';
  }
  if (requested === "serper") {
    return 'Set SERPER_API_KEY to fetch the SERP, or use provider "auto"/"dataforseo" with DATAFORSEO_API_KEY.';
  }
  return "No SERP provider configured: set DATAFORSEO_API_KEY (base64 login:password) or SERPER_API_KEY.";
}

async function fetchRankingUrls(input: {
  serpProvider: SerpProvider;
  keyword: string;
  login?: string;
  password?: string;
  serperApiKey?: string;
  fetchFn: FetchLike;
}): Promise<{ urls: string[] } | { reason: string }> {
  // Question Miner fetch shape requires init; ours has it optional and
  // returns a superset response, so this adapter needs no cast.
  const minerFetch: QuestionMinerFetchLike = (url, init) =>
    input.fetchFn(url, init);
  const config = {
    dataForSeoLogin: input.login,
    dataForSeoPassword: input.password,
    serperApiKey: input.serperApiKey,
    fetchFn: minerFetch,
  };
  const options = { queue: "live" as const, peopleAlsoAskClickDepth: 0 };
  try {
    const result =
      input.serpProvider === "dataforseo"
        ? await mineWithDataForSeo(config, [input.keyword], options)
        : await mineWithSerper(config, [input.keyword], options);
    if (!result.configured) return { reason: result.reason };
    return { urls: result.organicUrlsBySeed[input.keyword] ?? [] };
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    return {
      reason: `SERP lookup via ${input.serpProvider} failed: ${message}`,
    };
  }
}

function competitorUrls(
  rankingUrls: string[],
  ourHostname: string,
  maxPages: number,
): string[] {
  const external = rankingUrls.filter((url) => {
    const hostname = hostnameOf(url);
    return hostname !== null && hostname !== ourHostname;
  });
  return [...new Set(external)].slice(0, maxPages);
}

async function scrapeProfile(
  url: string,
  keyword: string,
  env: ProviderEnv,
  fetchFn: FetchLike,
): Promise<PageProfile | null> {
  const result = await scrapeUrlWithFirecrawl(url, {
    env,
    fetchFn,
    onlyMainContent: true,
  });
  if (!result.configured || !result.ok || !result.data.markdown?.trim()) {
    return null;
  }
  return extractPageProfile(
    {
      url: result.data.url || url,
      title: result.data.metadata.title,
      markdown: result.data.markdown,
      links: result.data.links,
    },
    keyword,
  );
}

/**
 * Optional FreeLLM synthesis over the deterministic brief. Any failure
 * (unconfigured, HTTP error, empty text) returns null — the brief is
 * always the deliverable, the LLM pass only prioritizes it.
 */
async function synthesizeWithLlm(input: {
  keyword: string;
  ourUrl: string;
  briefMarkdown: string;
  env: ProviderEnv;
  fetchFn: FetchLike;
  lane?: "freellm" | "groq" | "ergo" | "shared";
}): Promise<string | null> {
  const lane = input.lane ?? "freellm";
  const chatInput = {
    system:
      "You are an SEO strategist. Turn a deterministic SERP content-gap brief into a short, prioritized action list. Be specific and practical; do not invent statistics.",
    prompt: `Keyword: ${input.keyword}\nOur page: ${input.ourUrl}\n\nContent-gap brief:\n${input.briefMarkdown.slice(0, 12_000)}\n\nList the prioritized additions and improvements that would take our page above and beyond the ranking competitors, most impactful first.`,
    maxTokens: 1000,
  };
  const deps = { env: input.env, fetchFn: input.fetchFn };
  try {
    const result =
      lane === "groq"
        ? await groqChat(chatInput, deps)
        : lane === "ergo" || lane === "shared"
          ? await openRouterLaneChat(lane, chatInput, deps)
          : await freeLlmChat(chatInput, deps);
    if (result.configured && result.ok && result.data.text.trim()) {
      return result.data.text;
    }
  } catch {
    // Fall through to null.
  }
  return null;
}

export async function runSerpGapOptimizer(
  input: SerpGapRunInput,
  deps?: { env?: Record<string, string | undefined>; fetchFn?: FetchLike },
): Promise<
  | {
      configured: false;
      reason: string;
      estimate: SerpGapCostEstimate;
      serpUrls: string[];
    }
  | {
      configured: true;
      serpProvider: string;
      estimate: SerpGapCostEstimate;
      serpUrls: string[];
      scrapedPages: number;
      failedUrls: string[];
      analysis: SerpGapAnalysis;
      briefMarkdown: string;
      llmSynthesis: string | null;
    }
> {
  const maxPages = clampMaxPages(input.maxPages);
  const keyword = input.keyword?.trim() ?? "";
  const ourUrl = input.ourUrl?.trim() ?? "";
  const ourHostname = hostnameOf(ourUrl);
  const requested = input.provider ?? "auto";
  const fallbackEstimate = estimateSerpGapCost({
    maxPages,
    provider: requested === "serper" ? "serper" : "dataforseo",
  });
  const notConfigured = (reason: string, serpUrls: string[] = []) => ({
    configured: false as const,
    reason,
    estimate: fallbackEstimate,
    serpUrls,
  });

  if (!keyword) return notConfigured("A non-empty keyword is required.");
  if (!ourHostname) {
    return notConfigured("ourUrl must be a valid http(s) URL.");
  }

  const env = await resolveEnv(deps?.env);
  const fetchFn = deps?.fetchFn ?? defaultFetch;
  const { login, password } = dataForSeoCredentials(env);
  const serperApiKey = env.SERPER_API_KEY?.trim() || undefined;
  const serpProvider = pickSerpProvider(
    requested,
    Boolean(login && password),
    Boolean(serperApiKey),
  );
  if (!serpProvider) return notConfigured(noSerpProviderReason(requested));

  const estimate = estimateSerpGapCost({ maxPages, provider: serpProvider });
  const fail = (reason: string, serpUrls: string[] = []) => ({
    configured: false as const,
    reason,
    estimate,
    serpUrls,
  });

  const ranking = await fetchRankingUrls({
    serpProvider,
    keyword,
    login,
    password,
    serperApiKey,
    fetchFn,
  });
  if ("reason" in ranking) return fail(ranking.reason);

  const serpUrls = competitorUrls(ranking.urls, ourHostname, maxPages);

  if (!env.FIRECRAWL_API_KEY?.trim()) {
    return fail(
      `Set FIRECRAWL_API_KEY to scrape the ${plural(serpUrls.length, "competitor page")} plus your page (estimated ${estimate.firecrawlCredits} Firecrawl credits). SERP URLs are returned so the cost can be approved before scraping.`,
      serpUrls,
    );
  }
  if (serpUrls.length < 2) {
    return fail(
      `Only ${plural(serpUrls.length, "competitor URL")} found in the top results for "${keyword}" (excluding your own domain); at least 2 are needed for a gap analysis.`,
      serpUrls,
    );
  }

  const failedUrls: string[] = [];
  const scrape = async (url: string) => {
    const profile = await scrapeProfile(url, keyword, env, fetchFn);
    if (!profile) failedUrls.push(url);
    return profile;
  };

  // Our page first: if it cannot be scraped, fail before spending
  // competitor credits. Sequential throughout to stay rate-friendly.
  const ourPage = await scrape(ourUrl);
  if (!ourPage) {
    return fail(
      `Could not scrape your page (${ourUrl}) with Firecrawl; competitor pages were not scraped.`,
      serpUrls,
    );
  }

  const competitors: PageProfile[] = [];
  for (const url of serpUrls) {
    const profile = await scrape(url);
    if (profile) competitors.push(profile);
  }
  if (competitors.length < 2) {
    return fail(
      `Only ${competitors.length} of ${serpUrls.length} competitor pages could be scraped; at least 2 are needed for a gap analysis. Failed: ${failedUrls.join(", ") || "none"}.`,
      serpUrls,
    );
  }

  const analysis = analyzeSerpGap({
    keyword,
    ourPage,
    competitors,
    ...(input.consensusThreshold === undefined
      ? {}
      : { consensusThreshold: input.consensusThreshold }),
  });
  const briefMarkdown = analysis.briefMarkdown;
  const llmSynthesis =
    input.useLlm !== false
      ? await synthesizeWithLlm({
          keyword,
          ourUrl,
          briefMarkdown,
          env,
          fetchFn,
          lane: input.lane,
        })
      : null;

  return {
    configured: true,
    serpProvider,
    estimate,
    serpUrls,
    scrapedPages: competitors.length + 1,
    failedUrls,
    analysis,
    briefMarkdown,
    llmSynthesis,
  };
}
