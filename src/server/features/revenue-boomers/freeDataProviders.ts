/* eslint-disable max-lines -- Revenue Boomers agency module: provider clients colocated to keep the fork surface isolated. */
import { identity, sort, sortBy } from "remeda";
import { z } from "zod";

/**
 * Free / cheap data providers for Revenue Boomers.
 *
 * Rules for this file:
 * - Env is passed in by the caller; nothing reads process.env and no key is
 *   ever logged or included in an error message.
 * - Fetch is injectable for tests. Only provider API URLs are fetched —
 *   no scraping.
 * - Unconfigured providers return { configured: false, guidance } instead
 *   of throwing, so the UI can show a setup/manual-import path.
 * - Where an endpoint/shape could not be verified, it is configurable via
 *   env and flagged with a VERIFY comment. Do not invent endpoints.
 */

export type ProviderEnv = Record<string, string | undefined>;

export type FetchLike = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  },
) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
}>;

export type ProviderResult<T> =
  | { configured: false; provider: string; guidance: string }
  | { configured: true; provider: string; ok: true; data: T }
  | { configured: true; provider: string; ok: false; error: string };

function envValue(env: ProviderEnv, name: string): string | null {
  const value = env[name]?.trim();
  return value ? value : null;
}

function toNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const parsed = Number(value.replace(/[$,%\s]/g, ""));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Open PageRank
// ---------------------------------------------------------------------------

export type PageRankResult = {
  domain: string;
  /** 0–10 decimal score, null when the provider has no data. */
  pageRank: number | null;
  /** Global rank (lower = more authoritative), null when unknown. */
  rank: number | null;
};

const openPageRankResponseSchema = z.object({
  response: z.array(
    z.object({
      domain: z.string(),
      page_rank_decimal: z.union([z.number(), z.string()]).nullish(),
      page_rank_integer: z.union([z.number(), z.string()]).nullish(),
      rank: z.union([z.number(), z.string()]).nullish(),
      error: z.string().nullish(),
    }),
  ),
});

/**
 * Open PageRank batch lookup (max 100 domains per call; larger lists are
 * chunked). Key: OPEN_PAGERANK_API_KEY, sent as the `API-OPR` header.
 *
 * VERIFY: research (Dec 2026) said Open PageRank moved to Keywords
 * Everywhere in mid-2026 and old keys died 2026-09-30. The base URL is
 * therefore configurable via OPEN_PAGERANK_BASE_URL — confirm the current
 * endpoint, header, and response shape before relying on this in prod.
 */
export async function getOpenPageRank(
  domains: string[],
  deps: { env: ProviderEnv; fetchFn: FetchLike },
): Promise<ProviderResult<PageRankResult[]>> {
  const provider = "open-pagerank";
  const apiKey = envValue(deps.env, "OPEN_PAGERANK_API_KEY");
  if (!apiKey) {
    return {
      configured: false,
      provider,
      guidance:
        "Set OPEN_PAGERANK_API_KEY (and OPEN_PAGERANK_BASE_URL if the endpoint moved) to enable Open PageRank lookups.",
    };
  }
  const baseUrl =
    envValue(deps.env, "OPEN_PAGERANK_BASE_URL") ??
    "https://openpagerank.com/api/v1.0/getPageRank";
  const unique = [
    ...new Set(domains.map((d) => d.trim().toLowerCase()).filter(Boolean)),
  ];
  const results: PageRankResult[] = [];
  try {
    for (let i = 0; i < unique.length; i += 100) {
      const batch = unique.slice(i, i + 100);
      const url = new URL(baseUrl);
      for (const domain of batch) url.searchParams.append("domains[]", domain);
      const response = await deps.fetchFn(url.toString(), {
        headers: { "API-OPR": apiKey, Accept: "application/json" },
      });
      if (!response.ok) {
        return {
          configured: true,
          provider,
          ok: false,
          error: `Open PageRank request failed with HTTP ${response.status}`,
        };
      }
      const parsed = openPageRankResponseSchema.safeParse(
        await response.json(),
      );
      if (!parsed.success) {
        return {
          configured: true,
          provider,
          ok: false,
          error: "Open PageRank response did not match the expected shape",
        };
      }
      for (const row of parsed.data.response) {
        results.push({
          domain: row.domain,
          pageRank: toNumber(row.page_rank_decimal ?? row.page_rank_integer),
          rank: toNumber(row.rank),
        });
      }
    }
  } catch {
    return {
      configured: true,
      provider,
      ok: false,
      error: "Open PageRank request failed (network or invalid base URL)",
    };
  }
  return { configured: true, provider, ok: true, data: results };
}

// ---------------------------------------------------------------------------
// CSV / TSV import parsing (Bing Webmaster Tools, Ahrefs Free exports)
// ---------------------------------------------------------------------------

export type ImportedBacklink = {
  sourceUrl: string;
  sourceDomain: string | null;
  anchor: string | null;
  authority: number | null;
  targetUrl: string | null;
};

export type ImportedKeyword = {
  keyword: string;
  clicks: number | null;
  impressions: number | null;
  ctr: number | null;
  position: number | null;
  volume: number | null;
  url: string | null;
};

export type CsvImportResult = {
  kind: "backlinks" | "keywords" | "unknown";
  backlinks: ImportedBacklink[];
  keywords: ImportedKeyword[];
  skippedRows: number;
};

/** Minimal CSV/TSV parser: quotes, escaped quotes, CRLF, delimiter sniffing. */
export function parseDelimited(text: string): Record<string, string>[] {
  const clean = text.replace(/^\uFEFF/, "");
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? "";
  const delimiter = ["\t", ";", ","].reduce((best, candidate) =>
    firstLine.split(candidate).length > firstLine.split(best).length
      ? candidate
      : best,
  );
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && clean[i + 1] === "\n") i += 1;
      row.push(field);
      field = "";
      if (row.some((cell) => cell.trim() !== "")) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((cell) => cell.trim() !== "")) rows.push(row);
  if (rows.length === 0) return [];

  const headers = rows[0].map((h) => h.trim());
  return rows.slice(1).map((cells) => {
    const record: Record<string, string> = {};
    headers.forEach((header, index) => {
      record[header] = (cells[index] ?? "").trim();
    });
    return record;
  });
}

function normalizeHeader(header: string): string {
  return header.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function pick(row: Record<string, string>, names: string[]): string | null {
  const byNormalized = new Map(
    Object.entries(row).map(([k, v]) => [normalizeHeader(k), v]),
  );
  for (const name of names) {
    const value = byNormalized.get(normalizeHeader(name));
    if (value !== undefined && value !== "") return value;
  }
  return null;
}

function domainOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

function parseImport(text: string): CsvImportResult {
  const rows = parseDelimited(text);
  const headers =
    rows.length > 0 ? Object.keys(rows[0]).map(normalizeHeader) : [];
  const isKeywords = headers.some((h) =>
    ["keyword", "query", "searchquery", "keywords"].includes(h),
  );
  const isBacklinks =
    !isKeywords &&
    headers.some((h) =>
      [
        "url",
        "sourceurl",
        "referringpageurl",
        "referringurl",
        "backlink",
        "anchor",
        "anchortext",
      ].includes(h),
    );

  const result: CsvImportResult = {
    kind: isKeywords ? "keywords" : isBacklinks ? "backlinks" : "unknown",
    backlinks: [],
    keywords: [],
    skippedRows: 0,
  };

  for (const row of rows) {
    if (result.kind === "keywords") {
      const keyword = pick(row, [
        "keyword",
        "query",
        "search query",
        "keywords",
      ]);
      if (!keyword) {
        result.skippedRows += 1;
        continue;
      }
      result.keywords.push({
        keyword,
        clicks: toNumber(pick(row, ["clicks"])),
        impressions: toNumber(pick(row, ["impressions"])),
        ctr: toNumber(pick(row, ["ctr", "click through rate"])),
        position: toNumber(
          pick(row, ["position", "avg position", "average position", "rank"]),
        ),
        volume: toNumber(pick(row, ["volume", "search volume", "sv"])),
        url: pick(row, ["url", "landing page", "page"]),
      });
    } else if (result.kind === "backlinks") {
      const sourceUrl = pick(row, [
        "referring page url",
        "source url",
        "referring url",
        "url",
        "backlink",
        "page",
      ]);
      if (!sourceUrl) {
        result.skippedRows += 1;
        continue;
      }
      result.backlinks.push({
        sourceUrl,
        sourceDomain:
          pick(row, ["referring domain", "source domain", "domain"]) ??
          domainOf(sourceUrl),
        anchor: pick(row, ["anchor", "anchor text"]),
        authority: toNumber(
          pick(row, [
            "domain rating",
            "dr",
            "domain authority",
            "da",
            "authority",
          ]),
        ),
        targetUrl: pick(row, ["target url", "linked page", "destination url"]),
      });
    } else {
      result.skippedRows += 1;
    }
  }
  return result;
}

/**
 * Parse a Bing Webmaster Tools CSV export (backlinks or search keywords).
 * Column names vary by report/locale, so matching is by normalized header
 * with common aliases; unrecognized files return kind "unknown".
 */
export function parseBingWmtCsv(text: string): CsvImportResult {
  return parseImport(text);
}

/**
 * Bing Webmaster Tools API hook. No endpoint is called: the API surface
 * for backlink/keyword data was not verified, and inventing one would be
 * worse than manual import. Returns guidance either way.
 */
export function bingWmtHook(env: ProviderEnv): {
  configured: boolean;
  provider: string;
  mode: "manual-import";
  guidance: string;
} {
  const hasKey = envValue(env, "BING_WMT_API_KEY") !== null;
  return {
    configured: hasKey,
    provider: "bing-webmaster-tools",
    mode: "manual-import",
    guidance: hasKey
      ? "BING_WMT_API_KEY is set, but no verified API endpoint is wired yet — export CSV from Bing Webmaster Tools and import it (parseBingWmtCsv)."
      : "Export CSV from Bing Webmaster Tools and import it (parseBingWmtCsv). Optionally set BING_WMT_API_KEY for a future verified API integration.",
  };
}

/**
 * Parse an Ahrefs Free manual export (backlinks or keywords, CSV or TSV).
 * Same normalized shapes as the Bing import so downstream code is shared.
 */
export function parseAhrefsCsv(text: string): CsvImportResult {
  return parseImport(text);
}

// ---------------------------------------------------------------------------
// Keywords Everywhere volume lookup
// ---------------------------------------------------------------------------

export type KeywordVolume = {
  keyword: string;
  volume: number | null;
  cpcUsd: number | null;
  competition: number | null;
};

const keywordsEverywhereResponseSchema = z.union([
  z.object({
    data: z.array(
      z.object({
        keyword: z.string(),
        vol: z.union([z.number(), z.string()]).nullish(),
        volume: z.union([z.number(), z.string()]).nullish(),
        cpc: z
          .union([
            z.number(),
            z.string(),
            z.object({
              value: z.union([z.number(), z.string()]).nullish(),
            }),
          ])
          .nullish(),
        competition: z.union([z.number(), z.string()]).nullish(),
      }),
    ),
  }),
  z.array(z.object({ keyword: z.string() }).loose()),
]);

/**
 * Keywords Everywhere keyword-volume lookup.
 * Key: KEYWORDS_EVERYWHERE_API_KEY. Base URL configurable via
 * KEYWORDS_EVERYWHERE_BASE_URL.
 *
 * VERIFY: endpoint path, auth header style, and response shape below are
 * from the provider's long-standing public API but were not re-verified
 * live (Dec 2026) — especially given the Open PageRank acquisition. The
 * client fails gracefully ({ ok: false }) on any mismatch.
 */
export async function getKeywordVolumes(
  keywords: string[],
  deps: { env: ProviderEnv; fetchFn: FetchLike; country?: string },
): Promise<ProviderResult<KeywordVolume[]>> {
  const provider = "keywords-everywhere";
  const apiKey = envValue(deps.env, "KEYWORDS_EVERYWHERE_API_KEY");
  if (!apiKey) {
    return {
      configured: false,
      provider,
      guidance:
        "Set KEYWORDS_EVERYWHERE_API_KEY to enable Keywords Everywhere volume lookups.",
    };
  }
  const baseUrl =
    envValue(deps.env, "KEYWORDS_EVERYWHERE_BASE_URL") ??
    "https://api.keywordseverywhere.com/v1/get_keyword_data";
  const unique = [...new Set(keywords.map((k) => k.trim()).filter(Boolean))];
  if (unique.length === 0) {
    return { configured: true, provider, ok: true, data: [] };
  }
  try {
    const body = new URLSearchParams();
    for (const keyword of unique) body.append("kw[]", keyword);
    body.set("country", deps.country ?? "us");
    body.set("currency", "USD");
    body.set("dataSource", "cli");
    const response = await deps.fetchFn(baseUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
    });
    if (!response.ok) {
      return {
        configured: true,
        provider,
        ok: false,
        error: `Keywords Everywhere request failed with HTTP ${response.status}`,
      };
    }
    const parsed = keywordsEverywhereResponseSchema.safeParse(
      await response.json(),
    );
    if (!parsed.success) {
      return {
        configured: true,
        provider,
        ok: false,
        error: "Keywords Everywhere response did not match the expected shape",
      };
    }
    const rows = Array.isArray(parsed.data) ? parsed.data : parsed.data.data;
    const data: KeywordVolume[] = rows.map((row) => {
      const record = row as Record<string, unknown>;
      const cpc = record.cpc;
      return {
        keyword: String(record.keyword),
        volume: toNumber(record.vol ?? record.volume),
        cpcUsd: toNumber(
          cpc !== null && typeof cpc === "object"
            ? (cpc as Record<string, unknown>).value
            : cpc,
        ),
        competition: toNumber(record.competition),
      };
    });
    return { configured: true, provider, ok: true, data };
  } catch {
    return {
      configured: true,
      provider,
      ok: false,
      error: "Keywords Everywhere request failed (network or invalid base URL)",
    };
  }
}

// ---------------------------------------------------------------------------
// Common Crawl link intersect (pure logic; ETL plan as types/comments)
// ---------------------------------------------------------------------------

export function normalizeDomain(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split(/[/?#]/, 1)[0];
}

export type LinkGapTarget = {
  domain: string;
  /** How many tracked competitors this domain links to. */
  competitorCount: number;
  competitors: string[];
};

/**
 * Link-gap targets: domains linking to competitors but not to us, ranked
 * by how many competitors they link to (most first, then A–Z). Input sets
 * can come from any source (Common Crawl ETL, imports, provider APIs).
 */
export function linkIntersect(input: {
  ownReferringDomains: string[];
  competitors: { domain: string; referringDomains: string[] }[];
}): LinkGapTarget[] {
  const own = new Set(input.ownReferringDomains.map(normalizeDomain));
  const byDomain = new Map<string, Set<string>>();
  for (const competitor of input.competitors) {
    const competitorDomain = normalizeDomain(competitor.domain);
    for (const referring of competitor.referringDomains) {
      const domain = normalizeDomain(referring);
      if (!domain || domain === competitorDomain || own.has(domain)) continue;
      const set = byDomain.get(domain) ?? new Set<string>();
      set.add(competitorDomain);
      byDomain.set(domain, set);
    }
  }
  return sort(
    [...byDomain.entries()].map(([domain, competitors]) => ({
      domain,
      competitorCount: competitors.size,
      competitors: sortBy([...competitors], identity()),
    })),
    (a, b) =>
      b.competitorCount - a.competitorCount || a.domain.localeCompare(b.domain),
  );
}

/**
 * Common Crawl → DuckDB ETL plan (types/comments only — no download code
 * here; the crawl graph files are large and belong in a scheduled job with
 * its own storage budget, not in a request path).
 *
 * Plan:
 * 1. Pick the latest monthly crawl from the Common Crawl index list
 *    (https://index.commoncrawl.org/collinfo.json) — one crawl at a time.
 * 2. Download ONLY the domain-level graph edges for that crawl
 *    (cc-main-YYYY-WW-domain-edges.txt.gz from the crawl's graph prefix on
 *    data.commoncrawl.org), never the full WARC/WAT corpus.
 * 3. Stream-filter edges where the target domain is in the tracked set
 *    (own domain + competitors) before loading — the raw edge file is
 *    tens of GB; the filtered slice is small.
 * 4. Load the slice into DuckDB (table below), dedupe (source, target),
 *    and stamp crawl_id + loaded_at.
 * 5. Referring-domain sets per tracked domain = SELECT DISTINCT source
 *    …; feed them to linkIntersect(). Refresh monthly, keep last 2 crawls
 *    for diffing, delete older slices.
 *
 * VERIFY before building: current graph file naming/prefix and sizes on
 * data.commoncrawl.org, and DuckDB licensing/embedding choice for the
 * deployment target (permissive-only rule).
 */
export type CommonCrawlEtlPlan = {
  crawlId: string;
  trackedDomains: string[];
  tables: {
    domainEdges: {
      columns: ["crawl_id", "source_domain", "target_domain", "loaded_at"];
    };
  };
  refreshCadence: "monthly";
  retainCrawls: number;
};

export const COMMON_CRAWL_ETL_PLAN: Omit<
  CommonCrawlEtlPlan,
  "crawlId" | "trackedDomains"
> = {
  tables: {
    domainEdges: {
      columns: ["crawl_id", "source_domain", "target_domain", "loaded_at"],
    },
  },
  refreshCadence: "monthly",
  retainCrawls: 2,
};
