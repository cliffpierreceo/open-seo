/* eslint-disable max-lines -- Revenue Boomers agency module: provider clients colocated to keep the fork surface isolated. */
import { z } from "zod";
import type {
  FetchLike,
  ProviderEnv,
  ProviderResult,
} from "./freeDataProviders";

/**
 * Free API providers for Revenue Boomers (verified live 2026-12-14).
 *
 * Key requirements:
 * - PageSpeed Insights: key optional. Works keyless, but the shared keyless
 *   quota is often exhausted (HTTP 429); set GOOGLE_PSI_API_KEY for
 *   frequent/automated queries.
 * - CrUX: key required. The same free Google Cloud key works for both —
 *   enable the PageSpeed Insights API and the Chrome UX Report API on it
 *   and set GOOGLE_PSI_API_KEY. No billing account needed.
 * - Common Crawl and Wayback CDX: no key.
 *
 * Commercial use: Google APIs are used on their free tier; Common Crawl and
 * Wayback are public data — be considerate with request rate (no retry
 * loops here; callers should space calls out).
 *
 * Env is passed in by the caller; nothing reads process.env and no key is
 * ever logged or included in an error message. Fetch is injectable for
 * tests. Only the providers' own API URLs are fetched.
 */

function envValue(env: ProviderEnv, name: string): string | null {
  const value = env[name]?.trim();
  return value ? value : null;
}

function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return 25;
  return Math.min(100, Math.max(1, Math.floor(limit)));
}

function toNumber(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

// ---------------------------------------------------------------------------
// PageSpeed Insights
// ---------------------------------------------------------------------------

export type PageSpeedResult = {
  url: string;
  strategy: "mobile" | "desktop";
  keyUsed: boolean;
  scores: {
    performance: number | null;
    accessibility: number | null;
    bestPractices: number | null;
    seo: number | null;
  };
  lab: {
    lcpMs: number | null;
    fcpMs: number | null;
    tbtMs: number | null;
    cls: number | null;
    speedIndexMs: number | null;
  };
  field: {
    overallCategory: string | null;
    lcpP75Ms: number | null;
    clsP75: number | null;
    inpP75Ms: number | null;
  } | null;
};

const categorySchema = z.object({ score: z.number().nullish() }).nullish();
const auditSchema = z.object({ numericValue: z.number().nullish() }).nullish();
const fieldMetricSchema = z
  .object({ percentile: z.number().nullish() })
  .nullish();

const pageSpeedResponseSchema = z.object({
  lighthouseResult: z.object({
    categories: z
      .object({
        performance: categorySchema,
        accessibility: categorySchema,
        "best-practices": categorySchema,
        seo: categorySchema,
      })
      .nullish(),
    audits: z
      .object({
        "largest-contentful-paint": auditSchema,
        "first-contentful-paint": auditSchema,
        "total-blocking-time": auditSchema,
        "cumulative-layout-shift": auditSchema,
        "speed-index": auditSchema,
      })
      .nullish(),
  }),
  loadingExperience: z
    .object({
      overall_category: z.string().nullish(),
      metrics: z
        .object({
          LARGEST_CONTENTFUL_PAINT_MS: fieldMetricSchema,
          CUMULATIVE_LAYOUT_SHIFT_SCORE: fieldMetricSchema,
          INTERACTION_TO_NEXT_PAINT: fieldMetricSchema,
        })
        .nullish(),
    })
    .nullish(),
});

function score100(score: number | null | undefined): number | null {
  return score === null || score === undefined ? null : Math.round(score * 100);
}

function mapPageSpeedResult(
  data: z.infer<typeof pageSpeedResponseSchema>,
  url: string,
  strategy: "mobile" | "desktop",
  keyUsed: boolean,
): PageSpeedResult {
  const { categories, audits } = data.lighthouseResult;
  const field = data.loadingExperience;
  return {
    url,
    strategy,
    keyUsed,
    scores: {
      performance: score100(categories?.performance?.score),
      accessibility: score100(categories?.accessibility?.score),
      bestPractices: score100(categories?.["best-practices"]?.score),
      seo: score100(categories?.seo?.score),
    },
    lab: {
      lcpMs: audits?.["largest-contentful-paint"]?.numericValue ?? null,
      fcpMs: audits?.["first-contentful-paint"]?.numericValue ?? null,
      tbtMs: audits?.["total-blocking-time"]?.numericValue ?? null,
      cls: audits?.["cumulative-layout-shift"]?.numericValue ?? null,
      speedIndexMs: audits?.["speed-index"]?.numericValue ?? null,
    },
    field: field
      ? {
          overallCategory: field.overall_category ?? null,
          lcpP75Ms:
            field.metrics?.LARGEST_CONTENTFUL_PAINT_MS?.percentile ?? null,
          clsP75:
            field.metrics?.CUMULATIVE_LAYOUT_SHIFT_SCORE?.percentile ?? null,
          inpP75Ms:
            field.metrics?.INTERACTION_TO_NEXT_PAINT?.percentile ?? null,
        }
      : null,
  };
}

/**
 * PageSpeed Insights (Lighthouse lab data + CrUX field data when present).
 * Keyless calls are allowed; GOOGLE_PSI_API_KEY is appended when set.
 */
export async function getPageSpeedInsights(
  url: string,
  deps: {
    env: ProviderEnv;
    fetchFn: FetchLike;
    strategy?: "mobile" | "desktop";
  },
): Promise<ProviderResult<PageSpeedResult>> {
  const provider = "pagespeed-insights";
  const target = url.trim();
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(target);
  } catch {
    return {
      configured: true,
      provider,
      ok: false,
      error: "PageSpeed Insights needs a valid http(s) URL",
    };
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return {
      configured: true,
      provider,
      ok: false,
      error: "PageSpeed Insights needs a valid http(s) URL",
    };
  }

  const strategy = deps.strategy ?? "mobile";
  const apiKey = envValue(deps.env, "GOOGLE_PSI_API_KEY");
  const requestUrl = new URL(
    "https://www.googleapis.com/pagespeedonline/v5/runPagespeed",
  );
  requestUrl.searchParams.set("url", target);
  requestUrl.searchParams.set("strategy", strategy);
  for (const category of [
    "performance",
    "accessibility",
    "best-practices",
    "seo",
  ]) {
    requestUrl.searchParams.append("category", category);
  }
  if (apiKey) requestUrl.searchParams.set("key", apiKey);

  try {
    const response = await deps.fetchFn(requestUrl.toString(), {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      if (response.status === 429 && !apiKey) {
        return {
          configured: true,
          provider,
          ok: false,
          error:
            "PageSpeed Insights keyless shared quota exhausted (HTTP 429). Set GOOGLE_PSI_API_KEY (free Google Cloud key) to use your own quota.",
        };
      }
      return {
        configured: true,
        provider,
        ok: false,
        error: `PageSpeed Insights request failed with HTTP ${response.status}`,
      };
    }
    const parsed = pageSpeedResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
      return {
        configured: true,
        provider,
        ok: false,
        error: "PageSpeed Insights response did not match the expected shape",
      };
    }
    return {
      configured: true,
      provider,
      ok: true,
      data: mapPageSpeedResult(parsed.data, target, strategy, apiKey !== null),
    };
  } catch {
    return {
      configured: true,
      provider,
      ok: false,
      error: "PageSpeed Insights request failed (network error)",
    };
  }
}

// ---------------------------------------------------------------------------
// Chrome UX Report (CrUX)
// ---------------------------------------------------------------------------

export type CruxResult = {
  target: string;
  formFactor: string | null;
  metrics: {
    lcpP75Ms: number | null;
    clsP75: number | null;
    inpP75Ms: number | null;
    fcpP75Ms: number | null;
    ttfbP75Ms: number | null;
  };
  collectionPeriod: { firstDate: string | null; lastDate: string | null };
};

const cruxMetricSchema = z
  .object({
    percentiles: z
      .object({ p75: z.union([z.number(), z.string()]).nullish() })
      .nullish(),
  })
  .nullish();

const cruxDateSchema = z
  .object({
    year: z.number(),
    month: z.number(),
    day: z.number(),
  })
  .nullish();

const cruxResponseSchema = z.object({
  record: z.object({
    metrics: z
      .object({
        largest_contentful_paint: cruxMetricSchema,
        cumulative_layout_shift: cruxMetricSchema,
        interaction_to_next_paint: cruxMetricSchema,
        first_contentful_paint: cruxMetricSchema,
        experimental_time_to_first_byte: cruxMetricSchema,
      })
      .nullish(),
    collectionPeriod: z
      .object({ firstDate: cruxDateSchema, lastDate: cruxDateSchema })
      .nullish(),
  }),
});

function formatCruxDate(
  date: { year: number; month: number; day: number } | null | undefined,
): string | null {
  if (!date) return null;
  const month = String(date.month).padStart(2, "0");
  const day = String(date.day).padStart(2, "0");
  return `${date.year}-${month}-${day}`;
}

/**
 * CrUX field data for exactly one of url / origin. Requires
 * GOOGLE_PSI_API_KEY (free key with the Chrome UX Report API enabled).
 * HTTP 404 means no field data — not enough Chrome traffic for the target.
 */
export async function getCruxRecord(
  input: {
    url?: string;
    origin?: string;
    formFactor?: "PHONE" | "DESKTOP" | "TABLET";
  },
  deps: { env: ProviderEnv; fetchFn: FetchLike },
): Promise<ProviderResult<CruxResult>> {
  const provider = "crux";
  const apiKey = envValue(deps.env, "GOOGLE_PSI_API_KEY");
  if (!apiKey) {
    return {
      configured: false,
      provider,
      guidance:
        "Create one free Google Cloud API key, enable both the PageSpeed Insights API and the Chrome UX Report API on it, and set GOOGLE_PSI_API_KEY to enable CrUX field data.",
    };
  }
  const url = input.url?.trim() || null;
  const origin = input.origin?.trim() || null;
  const target = url ?? origin;
  if (!target || (url !== null && origin !== null)) {
    return {
      configured: true,
      provider,
      ok: false,
      error: "CrUX needs exactly one of url or origin",
    };
  }

  const requestUrl = new URL(
    "https://chromeuxreport.googleapis.com/v1/records:queryRecord",
  );
  requestUrl.searchParams.set("key", apiKey);
  const body: Record<string, string> = url ? { url } : { origin: target };
  if (input.formFactor) body.formFactor = input.formFactor;

  try {
    const response = await deps.fetchFn(requestUrl.toString(), {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (response.status === 404) {
      return {
        configured: true,
        provider,
        ok: false,
        error: "No CrUX field data for this target (not enough Chrome traffic)",
      };
    }
    if (!response.ok) {
      return {
        configured: true,
        provider,
        ok: false,
        error: `CrUX request failed with HTTP ${response.status}`,
      };
    }
    const parsed = cruxResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
      return {
        configured: true,
        provider,
        ok: false,
        error: "CrUX response did not match the expected shape",
      };
    }
    const { metrics, collectionPeriod } = parsed.data.record;
    return {
      configured: true,
      provider,
      ok: true,
      data: {
        target,
        formFactor: input.formFactor ?? null,
        metrics: {
          lcpP75Ms: toNumber(
            metrics?.largest_contentful_paint?.percentiles?.p75,
          ),
          // CLS p75 arrives as a string like "0.05".
          clsP75: toNumber(metrics?.cumulative_layout_shift?.percentiles?.p75),
          inpP75Ms: toNumber(
            metrics?.interaction_to_next_paint?.percentiles?.p75,
          ),
          fcpP75Ms: toNumber(metrics?.first_contentful_paint?.percentiles?.p75),
          ttfbP75Ms: toNumber(
            metrics?.experimental_time_to_first_byte?.percentiles?.p75,
          ),
        },
        collectionPeriod: {
          firstDate: formatCruxDate(collectionPeriod?.firstDate),
          lastDate: formatCruxDate(collectionPeriod?.lastDate),
        },
      },
    };
  } catch {
    return {
      configured: true,
      provider,
      ok: false,
      error: "CrUX request failed (network error)",
    };
  }
}

// ---------------------------------------------------------------------------
// Common Crawl index
// ---------------------------------------------------------------------------

export type CommonCrawlCapture = {
  url: string;
  timestamp: string;
  status: string | null;
  mime: string | null;
};

export type CommonCrawlResult = {
  crawlId: string;
  target: string;
  count: number;
  captures: CommonCrawlCapture[];
};

const collinfoSchema = z.array(
  z.object({ id: z.string(), "cdx-api": z.string() }),
);

const commonCrawlLineSchema = z.object({
  url: z.string(),
  timestamp: z.union([z.string(), z.number()]),
  status: z.union([z.string(), z.number()]).nullish(),
  mime: z.string().nullish(),
});

/**
 * Common Crawl captures for a target (no key). Uses the newest crawl from
 * collinfo.json unless crawlId is given. A bare domain (no path) is queried
 * as `{domain}/*` with protocol/www stripped; anything with a path is
 * passed through as-is. HTTP 404 means no captures. The index server can
 * 503/504 under load — surfaced as ok:false, never retried in a loop.
 */
export async function getCommonCrawlCaptures(
  target: string,
  deps: { fetchFn: FetchLike; limit?: number; crawlId?: string },
): Promise<ProviderResult<CommonCrawlResult>> {
  const provider = "common-crawl";
  const trimmed = target.trim();
  if (!trimmed) {
    return {
      configured: true,
      provider,
      ok: false,
      error: "Common Crawl needs a non-empty target",
    };
  }
  const limit = clampLimit(deps.limit);
  const withoutProtocol = trimmed
    .replace(/^https?:\/\//i, "")
    .replace(/\/$/, "");
  const queryTarget = /[/?#]/.test(withoutProtocol)
    ? trimmed
    : `${withoutProtocol.replace(/^www\./i, "")}/*`;

  try {
    let crawlId = deps.crawlId?.trim() || null;
    let cdxApi: string;
    if (crawlId) {
      cdxApi = `https://index.commoncrawl.org/${crawlId}-index`;
    } else {
      const collinfo = await deps.fetchFn(
        "https://index.commoncrawl.org/collinfo.json",
        { headers: { Accept: "application/json" } },
      );
      if (!collinfo.ok) {
        return {
          configured: true,
          provider,
          ok: false,
          error: `Common Crawl collinfo request failed with HTTP ${collinfo.status}`,
        };
      }
      const parsed = collinfoSchema.safeParse(await collinfo.json());
      if (!parsed.success || parsed.data.length === 0) {
        return {
          configured: true,
          provider,
          ok: false,
          error:
            "Common Crawl collinfo response did not match the expected shape",
        };
      }
      crawlId = parsed.data[0].id;
      cdxApi = parsed.data[0]["cdx-api"];
    }

    const requestUrl = new URL(cdxApi);
    requestUrl.searchParams.set("url", queryTarget);
    requestUrl.searchParams.set("output", "json");
    requestUrl.searchParams.set("limit", String(limit));
    const response = await deps.fetchFn(requestUrl.toString(), {
      headers: { Accept: "application/json" },
    });
    if (response.status === 404) {
      return {
        configured: true,
        provider,
        ok: true,
        data: { crawlId, target: trimmed, count: 0, captures: [] },
      };
    }
    if (!response.ok) {
      return {
        configured: true,
        provider,
        ok: false,
        error: `Common Crawl request failed with HTTP ${response.status}`,
      };
    }
    const captures: CommonCrawlCapture[] = [];
    for (const line of (await response.text()).split(/\r?\n/)) {
      if (!line.trim()) continue;
      let json: unknown;
      try {
        json = JSON.parse(line);
      } catch {
        continue;
      }
      const parsed = commonCrawlLineSchema.safeParse(json);
      if (!parsed.success) continue;
      captures.push({
        url: parsed.data.url,
        timestamp: String(parsed.data.timestamp),
        status:
          parsed.data.status === null || parsed.data.status === undefined
            ? null
            : String(parsed.data.status),
        mime: parsed.data.mime ?? null,
      });
    }
    return {
      configured: true,
      provider,
      ok: true,
      data: { crawlId, target: trimmed, count: captures.length, captures },
    };
  } catch {
    return {
      configured: true,
      provider,
      ok: false,
      error: "Common Crawl request failed (network error)",
    };
  }
}

// ---------------------------------------------------------------------------
// Wayback Machine CDX
// ---------------------------------------------------------------------------

export type WaybackCapture = {
  timestamp: string;
  original: string;
  statusCode: string | null;
  mimeType: string | null;
  snapshotUrl: string;
};

export type WaybackResult = {
  target: string;
  count: number;
  captures: WaybackCapture[];
};

const waybackResponseSchema = z.array(
  z.array(z.union([z.string(), z.number(), z.null()])),
);

/**
 * Wayback Machine captures for a target (no key), most recent first via a
 * negative CDX limit. An empty array means no captures.
 */
export async function getWaybackCaptures(
  target: string,
  deps: {
    fetchFn: FetchLike;
    limit?: number;
    matchType?: "exact" | "prefix" | "host" | "domain";
  },
): Promise<ProviderResult<WaybackResult>> {
  const provider = "wayback";
  const trimmed = target.trim();
  if (!trimmed) {
    return {
      configured: true,
      provider,
      ok: false,
      error: "Wayback needs a non-empty target",
    };
  }
  const limit = clampLimit(deps.limit);
  const requestUrl = new URL("https://web.archive.org/cdx/search/cdx");
  requestUrl.searchParams.set("url", trimmed);
  requestUrl.searchParams.set("output", "json");
  requestUrl.searchParams.set("fl", "timestamp,original,statuscode,mimetype");
  requestUrl.searchParams.set("limit", `-${limit}`);
  if (deps.matchType) requestUrl.searchParams.set("matchType", deps.matchType);

  try {
    const response = await deps.fetchFn(requestUrl.toString(), {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      return {
        configured: true,
        provider,
        ok: false,
        error: `Wayback request failed with HTTP ${response.status}`,
      };
    }
    const parsed = waybackResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
      return {
        configured: true,
        provider,
        ok: false,
        error: "Wayback response did not match the expected shape",
      };
    }
    const rows = parsed.data;
    const hasHeader = rows.length > 0 && rows[0][0] === "timestamp";
    const header = hasHeader ? rows[0].map(String) : [];
    const column = (name: string, fallback: number) => {
      const index = header.indexOf(name);
      return index >= 0 ? index : fallback;
    };
    const timestampCol = column("timestamp", 0);
    const originalCol = column("original", 1);
    const statusCol = column("statuscode", 2);
    const mimeCol = column("mimetype", 3);

    const captures: WaybackCapture[] = [];
    for (const row of hasHeader ? rows.slice(1) : rows) {
      const timestamp = row[timestampCol];
      const original = row[originalCol];
      if (timestamp === null || timestamp === undefined || !original) continue;
      const statusCode = row[statusCol];
      const mimeType = row[mimeCol];
      captures.push({
        timestamp: String(timestamp),
        original: String(original),
        statusCode:
          statusCode === null || statusCode === undefined
            ? null
            : String(statusCode),
        mimeType:
          mimeType === null || mimeType === undefined ? null : String(mimeType),
        snapshotUrl: `https://web.archive.org/web/${timestamp}/${original}`,
      });
    }
    return {
      configured: true,
      provider,
      ok: true,
      data: { target: trimmed, count: captures.length, captures },
    };
  } catch {
    return {
      configured: true,
      provider,
      ok: false,
      error: "Wayback request failed (network error)",
    };
  }
}
