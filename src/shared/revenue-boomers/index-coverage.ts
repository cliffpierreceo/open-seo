import { sort } from "remeda";
import { z } from "zod";

// Index coverage monitoring: diff sitemap URLs vs crawled URLs vs Search
// Console indexed URLs, and flag noindex/canonical conflicts. Pure logic
// only — submission lives in the upstream IndexNowService; the payload
// builder here just shapes (and chunks) what would be submitted.

/**
 * Canonical form for comparing URLs across sources, which disagree on
 * trailing slashes, fragments, host casing, and query order. Scheme and
 * www-vs-apex are NOT merged: those are genuinely different URLs and a
 * mismatch there is a real finding. Returns null for unparseable input.
 */
export function normalizeUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  url.hash = "";
  // The URL parser already drops default ports; make it explicit anyway.
  if (
    (url.protocol === "https:" && url.port === "443") ||
    (url.protocol === "http:" && url.port === "80")
  ) {
    url.port = "";
  }
  url.pathname = url.pathname.replace(/\/+$/, "") || "/";
  if (url.search) {
    const params = new URLSearchParams(url.search);
    params.sort();
    url.search = params.toString();
  }
  return url.toString();
}

function normalizeSet(urls: string[], invalid: string[]): Set<string> {
  const set = new Set<string>();
  for (const raw of urls) {
    const normalized = normalizeUrl(raw);
    if (normalized === null) {
      invalid.push(raw);
    } else {
      set.add(normalized);
    }
  }
  return set;
}

function difference(a: Set<string>, b: Set<string>): string[] {
  return sort(
    [...a].filter((url) => !b.has(url)),
    (x, y) => x.localeCompare(y),
  );
}

// ---------------------------------------------------------------------------
// Coverage diff
// ---------------------------------------------------------------------------

export const pageFlagsSchema = z.object({
  url: z.string().min(1),
  noindex: z.boolean().optional(),
  /** Canonical target as declared on the page; null/absent = none declared. */
  canonical: z.string().nullable().optional(),
});
export type PageFlags = z.infer<typeof pageFlagsSchema>;

export const indexCoverageInputSchema = z.object({
  sitemapUrls: z.array(z.string()),
  crawledUrls: z.array(z.string()),
  /** URLs Search Console reports as indexed. */
  indexedUrls: z.array(z.string()),
  /** Per-page crawl flags for conflict detection. */
  pages: z.array(pageFlagsSchema).default([]),
});
export type IndexCoverageInput = z.input<typeof indexCoverageInputSchema>;

export type IndexConflictType =
  | "noindex-in-sitemap"
  | "noindex-but-indexed"
  | "canonicalized-in-sitemap"
  | "canonical-target-not-indexed"
  | "canonical-target-noindex"
  | "canonical-chain";

export interface IndexConflict {
  url: string;
  type: IndexConflictType;
  detail: string;
}

export interface IndexCoverageReport {
  counts: {
    sitemap: number;
    crawled: number;
    indexed: number;
    missingFromIndex: number;
    indexedNotInSitemap: number;
    inSitemapNotCrawled: number;
    crawledNotInSitemap: number;
    indexedNotCrawled: number;
  };
  /** Fraction of sitemap URLs that are indexed (1 when sitemap is empty). */
  coverageRate: number;
  /** In the sitemap but not indexed — the fix-first list. */
  missingFromIndex: string[];
  /** Indexed but absent from the sitemap (add it, or it should not be indexed). */
  indexedNotInSitemap: string[];
  /** In the sitemap but the crawler never reached it (blocked or broken?). */
  inSitemapNotCrawled: string[];
  /** Crawled but not in the sitemap (orphan or deliberately excluded). */
  crawledNotInSitemap: string[];
  /** Indexed but the crawler missed it (weak internal linking?). */
  indexedNotCrawled: string[];
  conflicts: IndexConflict[];
  /** Inputs that were not parseable http(s) URLs, excluded from the diff. */
  invalidUrls: string[];
}

export function analyzeIndexCoverage(
  input: IndexCoverageInput,
): IndexCoverageReport {
  const parsed = indexCoverageInputSchema.parse(input);
  const invalidUrls: string[] = [];
  const sitemap = normalizeSet(parsed.sitemapUrls, invalidUrls);
  const crawled = normalizeSet(parsed.crawledUrls, invalidUrls);
  const indexed = normalizeSet(parsed.indexedUrls, invalidUrls);

  const missingFromIndex = difference(sitemap, indexed);
  const indexedNotInSitemap = difference(indexed, sitemap);
  const inSitemapNotCrawled = difference(sitemap, crawled);
  const crawledNotInSitemap = difference(crawled, sitemap);
  const indexedNotCrawled = difference(indexed, crawled);

  // Flags keyed by normalized URL; first record wins on duplicates.
  const flagsByUrl = new Map<
    string,
    { noindex: boolean; canonical: string | null }
  >();
  for (const page of parsed.pages) {
    const url = normalizeUrl(page.url);
    if (url === null) {
      invalidUrls.push(page.url);
      continue;
    }
    if (flagsByUrl.has(url)) continue;
    flagsByUrl.set(url, {
      noindex: page.noindex ?? false,
      canonical: page.canonical ? normalizeUrl(page.canonical) : null,
    });
  }

  const conflicts: IndexConflict[] = [];
  for (const [url, flags] of flagsByUrl) {
    // An empty sitemap/indexed set usually means "not provided", so
    // conflicts that depend on those sets only fire when they have data.
    if (flags.noindex && sitemap.has(url)) {
      conflicts.push({
        url,
        type: "noindex-in-sitemap",
        detail: "Page is noindex but listed in the sitemap",
      });
    }
    if (flags.noindex && indexed.size > 0 && indexed.has(url)) {
      conflicts.push({
        url,
        type: "noindex-but-indexed",
        detail: "Page is noindex but Search Console reports it indexed",
      });
    }
    const canonical = flags.canonical;
    if (canonical && canonical !== url) {
      if (sitemap.has(url)) {
        conflicts.push({
          url,
          type: "canonicalized-in-sitemap",
          detail: `Sitemap lists this URL but it canonicalizes to ${canonical}`,
        });
      }
      if (indexed.size > 0 && !indexed.has(canonical)) {
        conflicts.push({
          url,
          type: "canonical-target-not-indexed",
          detail: `Canonical target ${canonical} is not indexed`,
        });
      }
      const targetFlags = flagsByUrl.get(canonical);
      if (targetFlags?.noindex) {
        conflicts.push({
          url,
          type: "canonical-target-noindex",
          detail: `Canonical target ${canonical} is noindex`,
        });
      }
      if (targetFlags?.canonical && targetFlags.canonical !== canonical) {
        conflicts.push({
          url,
          type: "canonical-chain",
          detail: `Canonical points to ${canonical}, which canonicalizes to ${targetFlags.canonical}`,
        });
      }
    }
  }
  const sortedConflicts = sort(
    conflicts,
    (a, b) => a.url.localeCompare(b.url) || a.type.localeCompare(b.type),
  );

  return {
    counts: {
      sitemap: sitemap.size,
      crawled: crawled.size,
      indexed: indexed.size,
      missingFromIndex: missingFromIndex.length,
      indexedNotInSitemap: indexedNotInSitemap.length,
      inSitemapNotCrawled: inSitemapNotCrawled.length,
      crawledNotInSitemap: crawledNotInSitemap.length,
      indexedNotCrawled: indexedNotCrawled.length,
    },
    coverageRate:
      sitemap.size === 0
        ? 1
        : (sitemap.size - missingFromIndex.length) / sitemap.size,
    missingFromIndex,
    indexedNotInSitemap,
    inSitemapNotCrawled,
    crawledNotInSitemap,
    indexedNotCrawled,
    conflicts: sortedConflicts,
    invalidUrls,
  };
}

// ---------------------------------------------------------------------------
// IndexNow payloads
// ---------------------------------------------------------------------------

/** IndexNow accepts at most 10,000 URLs per POST. */
export const INDEXNOW_MAX_URLS_PER_REQUEST = 10_000;

export const indexNowInputSchema = z.object({
  /** Bare host ("example.com"); a scheme/path is stripped if given. */
  host: z.string().min(1),
  /** IndexNow key: 8-128 letters, numbers, or dashes. */
  key: z.string().regex(/^[A-Za-z0-9-]{8,128}$/),
  /** Where the key file lives. Defaults to https://{host}/{key}.txt */
  keyLocation: z.string().url().optional(),
  urls: z.array(z.string()),
});
export type IndexNowInput = z.infer<typeof indexNowInputSchema>;

export interface IndexNowPayload {
  host: string;
  key: string;
  keyLocation: string;
  urlList: string[];
}

export interface IndexNowResult {
  /** One payload per chunk of up to 10,000 URLs, ready to POST. */
  payloads: IndexNowPayload[];
  /** URLs rejected as unparseable or off-host (IndexNow requires same host). */
  droppedUrls: string[];
}

function normalizeHost(raw: string): string {
  const host = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .split(/[/?#]/)[0]
    .replace(/:\d+$/, "")
    .replace(/\.$/, "");
  if (
    !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(
      host,
    )
  ) {
    throw new Error(`Invalid IndexNow host: ${raw}`);
  }
  return host;
}

/**
 * Build IndexNow POST payloads: validates the key, defaults the key
 * location, drops off-host/invalid URLs, dedupes, and chunks at the
 * 10,000-URL protocol cap. Submitted URLs are passed through verbatim.
 */
export function buildIndexNowPayloads(input: IndexNowInput): IndexNowResult {
  const parsed = indexNowInputSchema.parse(input);
  const host = normalizeHost(parsed.host);
  const keyLocation = parsed.keyLocation ?? `https://${host}/${parsed.key}.txt`;
  if (new URL(keyLocation).hostname !== host) {
    throw new Error(
      `IndexNow keyLocation must be on the same host (${host}): ${keyLocation}`,
    );
  }

  const accepted: string[] = [];
  const seen = new Set<string>();
  const droppedUrls: string[] = [];
  for (const raw of parsed.urls) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      droppedUrls.push(raw);
      continue;
    }
    const sameHost =
      (url.protocol === "https:" || url.protocol === "http:") &&
      url.hostname === host;
    if (!sameHost) {
      droppedUrls.push(raw);
      continue;
    }
    if (seen.has(raw)) continue;
    seen.add(raw);
    accepted.push(raw);
  }

  const payloads: IndexNowPayload[] = [];
  for (let i = 0; i < accepted.length; i += INDEXNOW_MAX_URLS_PER_REQUEST) {
    payloads.push({
      host,
      key: parsed.key,
      keyLocation,
      urlList: accepted.slice(i, i + INDEXNOW_MAX_URLS_PER_REQUEST),
    });
  }
  return { payloads, droppedUrls };
}
