import { z } from "zod";
import type {
  FetchLike,
  ProviderEnv,
  ProviderResult,
} from "./freeDataProviders";

/**
 * Firecrawl client — Revenue Boomers internal tooling.
 *
 * License boundary (Cliff's rule, 2026-12-14): Firecrawl's own code is
 * AGPL and is NOT copied, embedded, or vendored in this repo. This file
 * is our own HTTP client calling Firecrawl as an external service —
 * hosted api.firecrawl.dev by default, or a self-hosted internal
 * instance via FIRECRAWL_BASE_URL. The tool is internal (prospect SEO
 * audits), not sold or packaged.
 *
 * API shape verified against docs.firecrawl.dev on 2026-12-14:
 * - Base https://api.firecrawl.dev/v2, Authorization: Bearer <key>.
 * - POST /scrape {url, formats} -> {success, data:{markdown, links,
 *   metadata:{title, description, sourceURL, url, statusCode, ...}}}.
 *   1 credit/page; markdown+links adds no extra credit options.
 * - POST /map {url, limit, search?} -> {success, links:[{url, title?,
 *   description?}]}. 1 credit/call.
 * - POST /crawl {url, limit, scrapeOptions} -> {success, id, url?}.
 *   1 credit/page crawled; the API default limit is 10,000 pages, so we
 *   always send an explicit small limit.
 * - GET /crawl/{id} -> {status, total, completed, creditsUsed,
 *   expiresAt?, next?, data:[scrape documents]}.
 * Self-hosted instances may expose a different version prefix — point
 * FIRECRAWL_BASE_URL at the full API base (including /v2 if applicable).
 *
 * Rules: env is passed in, the key is never logged or put in an error,
 * fetch is injectable for tests, and unconfigured returns guidance
 * instead of throwing (same contract as freeDataProviders.ts).
 */

const PROVIDER = "firecrawl";
const DEFAULT_BASE_URL = "https://api.firecrawl.dev/v2";
/** Credit-conscious caps: explicit limits, never the API's 10k default. */
export const FIRECRAWL_DEFAULT_MAP_LIMIT = 500;
export const FIRECRAWL_MAX_MAP_LIMIT = 5000;
export const FIRECRAWL_DEFAULT_CRAWL_LIMIT = 25;
export const FIRECRAWL_MAX_CRAWL_LIMIT = 500;

export type FirecrawlDeps = { env: ProviderEnv; fetchFn: FetchLike };

function apiKeyOf(env: ProviderEnv): string | null {
  const value = env.FIRECRAWL_API_KEY?.trim();
  return value ? value : null;
}

function baseUrlOf(env: ProviderEnv): string {
  const value = env.FIRECRAWL_BASE_URL?.trim();
  return (value || DEFAULT_BASE_URL).replace(/\/+$/, "");
}

function notConfigured<T>(): ProviderResult<T> {
  return {
    configured: false,
    provider: PROVIDER,
    guidance:
      "Set FIRECRAWL_API_KEY in Coolify to enable Firecrawl scrape/map/crawl (external API service; no Firecrawl code runs in this repo). Optionally set FIRECRAWL_BASE_URL for a self-hosted internal instance.",
  };
}

function failure<T>(error: string): ProviderResult<T> {
  return { configured: true, provider: PROVIDER, ok: false, error };
}

/** Only http(s) targets — never hand Firecrawl internal/other schemes. */
function validTargetUrl(raw: string): string | null {
  try {
    const url = new URL(raw.trim());
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

function clampLimit(
  value: number | undefined,
  fallback: number,
  max: number,
): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(1, Math.floor(value)));
}

async function callFirecrawl(
  deps: FirecrawlDeps,
  path: string,
  init: { method: "GET" | "POST"; body?: unknown },
): Promise<{ ok: true; json: unknown } | { ok: false; error: string }> {
  const apiKey = apiKeyOf(deps.env);
  if (!apiKey) return { ok: false, error: "not-configured" };
  try {
    const response = await deps.fetchFn(`${baseUrlOf(deps.env)}${path}`, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
        ...(init.body === undefined
          ? {}
          : { "Content-Type": "application/json" }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    if (!response.ok) {
      return {
        ok: false,
        error: `Firecrawl request failed with HTTP ${response.status}`,
      };
    }
    return { ok: true, json: await response.json() };
  } catch {
    return {
      ok: false,
      error: "Firecrawl request failed (network or invalid base URL)",
    };
  }
}

// ---------------------------------------------------------------------------
// Scrape: one URL -> markdown + metadata + links (1 credit)
// ---------------------------------------------------------------------------

export type FirecrawlScrape = {
  url: string;
  markdown: string | null;
  links: string[];
  metadata: {
    title: string | null;
    description: string | null;
    sourceUrl: string | null;
    statusCode: number | null;
  };
};

const scrapeDocumentSchema = z
  .object({
    markdown: z.string().nullish(),
    links: z.array(z.string()).nullish(),
    metadata: z
      .object({
        title: z.string().nullish(),
        description: z.string().nullish(),
        sourceURL: z.string().nullish(),
        url: z.string().nullish(),
        statusCode: z.number().nullish(),
      })
      .loose()
      .nullish(),
  })
  .loose();

const scrapeResponseSchema = z.object({
  success: z.boolean(),
  data: scrapeDocumentSchema.nullish(),
});

function toScrape(
  requestedUrl: string,
  doc: z.infer<typeof scrapeDocumentSchema>,
): FirecrawlScrape {
  return {
    url: doc.metadata?.url ?? doc.metadata?.sourceURL ?? requestedUrl,
    markdown: doc.markdown ?? null,
    links: doc.links ?? [],
    metadata: {
      title: doc.metadata?.title ?? null,
      description: doc.metadata?.description ?? null,
      sourceUrl: doc.metadata?.sourceURL ?? null,
      statusCode: doc.metadata?.statusCode ?? null,
    },
  };
}

export async function scrapeUrlWithFirecrawl(
  url: string,
  deps: FirecrawlDeps & { onlyMainContent?: boolean },
): Promise<ProviderResult<FirecrawlScrape>> {
  if (!apiKeyOf(deps.env)) return notConfigured();
  const target = validTargetUrl(url);
  if (!target) return failure("Firecrawl scrape needs a valid http(s) URL");
  const result = await callFirecrawl(deps, "/scrape", {
    method: "POST",
    body: {
      url: target,
      formats: ["markdown", "links"],
      onlyMainContent: deps.onlyMainContent ?? true,
    },
  });
  if (!result.ok) return failure(result.error);
  const parsed = scrapeResponseSchema.safeParse(result.json);
  if (!parsed.success || !parsed.data.success || !parsed.data.data) {
    return failure(
      "Firecrawl scrape response did not match the expected shape",
    );
  }
  return {
    configured: true,
    provider: PROVIDER,
    ok: true,
    data: toScrape(target, parsed.data.data),
  };
}

// ---------------------------------------------------------------------------
// Map: discover a site's URLs without scraping content (1 credit/call)
// ---------------------------------------------------------------------------

export type FirecrawlMapLink = {
  url: string;
  title: string | null;
  description: string | null;
};

const mapResponseSchema = z.object({
  success: z.boolean(),
  links: z
    .array(
      z.union([
        z.string(),
        z
          .object({
            url: z.string(),
            title: z.string().nullish(),
            description: z.string().nullish(),
          })
          .loose(),
      ]),
    )
    .nullish(),
});

export async function mapSiteWithFirecrawl(
  url: string,
  deps: FirecrawlDeps & { limit?: number; search?: string },
): Promise<ProviderResult<FirecrawlMapLink[]>> {
  if (!apiKeyOf(deps.env)) return notConfigured();
  const target = validTargetUrl(url);
  if (!target) return failure("Firecrawl map needs a valid http(s) URL");
  const result = await callFirecrawl(deps, "/map", {
    method: "POST",
    body: {
      url: target,
      limit: clampLimit(
        deps.limit,
        FIRECRAWL_DEFAULT_MAP_LIMIT,
        FIRECRAWL_MAX_MAP_LIMIT,
      ),
      ...(deps.search?.trim() ? { search: deps.search.trim() } : {}),
    },
  });
  if (!result.ok) return failure(result.error);
  const parsed = mapResponseSchema.safeParse(result.json);
  if (!parsed.success || !parsed.data.success) {
    return failure("Firecrawl map response did not match the expected shape");
  }
  return {
    configured: true,
    provider: PROVIDER,
    ok: true,
    data: (parsed.data.links ?? []).map((link) =>
      typeof link === "string"
        ? { url: link, title: null, description: null }
        : {
            url: link.url,
            title: link.title ?? null,
            description: link.description ?? null,
          },
    ),
  };
}

// ---------------------------------------------------------------------------
// Crawl: start a bounded job, then poll status (1 credit/page)
// ---------------------------------------------------------------------------

export type FirecrawlCrawlJob = { id: string; url: string | null };

const crawlStartResponseSchema = z.object({
  success: z.boolean(),
  id: z.string(),
  url: z.string().nullish(),
});

export async function startFirecrawlCrawl(
  url: string,
  deps: FirecrawlDeps & { limit?: number; maxDiscoveryDepth?: number },
): Promise<ProviderResult<FirecrawlCrawlJob>> {
  if (!apiKeyOf(deps.env)) return notConfigured();
  const target = validTargetUrl(url);
  if (!target) return failure("Firecrawl crawl needs a valid http(s) URL");
  const result = await callFirecrawl(deps, "/crawl", {
    method: "POST",
    body: {
      url: target,
      // Explicit ceiling: the API default is 10,000 pages = 10,000 credits.
      limit: clampLimit(
        deps.limit,
        FIRECRAWL_DEFAULT_CRAWL_LIMIT,
        FIRECRAWL_MAX_CRAWL_LIMIT,
      ),
      ...(deps.maxDiscoveryDepth === undefined
        ? {}
        : {
            maxDiscoveryDepth: Math.min(
              10,
              Math.max(0, Math.floor(deps.maxDiscoveryDepth)),
            ),
          }),
      scrapeOptions: { formats: ["markdown", "links"], onlyMainContent: true },
    },
  });
  if (!result.ok) return failure(result.error);
  const parsed = crawlStartResponseSchema.safeParse(result.json);
  if (!parsed.success || !parsed.data.success) {
    return failure("Firecrawl crawl response did not match the expected shape");
  }
  return {
    configured: true,
    provider: PROVIDER,
    ok: true,
    data: { id: parsed.data.id, url: parsed.data.url ?? null },
  };
}

export type FirecrawlCrawlStatus = {
  status: string;
  total: number | null;
  completed: number | null;
  creditsUsed: number | null;
  expiresAt: string | null;
  next: string | null;
  pages: FirecrawlScrape[];
};

const crawlStatusResponseSchema = z.object({
  status: z.string(),
  total: z.number().nullish(),
  completed: z.number().nullish(),
  creditsUsed: z.number().nullish(),
  expiresAt: z.string().nullish(),
  next: z.string().nullish(),
  data: z.array(scrapeDocumentSchema).nullish(),
});

export async function getFirecrawlCrawlStatus(
  jobId: string,
  deps: FirecrawlDeps,
): Promise<ProviderResult<FirecrawlCrawlStatus>> {
  if (!apiKeyOf(deps.env)) return notConfigured();
  const id = jobId.trim();
  if (!id) return failure("Firecrawl crawl status needs a job id");
  const result = await callFirecrawl(deps, `/crawl/${encodeURIComponent(id)}`, {
    method: "GET",
  });
  if (!result.ok) return failure(result.error);
  const parsed = crawlStatusResponseSchema.safeParse(result.json);
  if (!parsed.success) {
    return failure(
      "Firecrawl crawl status response did not match the expected shape",
    );
  }
  const data = parsed.data;
  return {
    configured: true,
    provider: PROVIDER,
    ok: true,
    data: {
      status: data.status,
      total: data.total ?? null,
      completed: data.completed ?? null,
      creditsUsed: data.creditsUsed ?? null,
      expiresAt: data.expiresAt ?? null,
      next: data.next ?? null,
      pages: (data.data ?? []).map((doc) => toScrape("", doc)),
    },
  };
}
