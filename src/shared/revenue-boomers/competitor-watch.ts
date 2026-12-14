/* eslint-disable max-lines -- Revenue Boomers agency module: parsers + diff logic colocated to keep the fork surface isolated. */
import { z } from "zod";

/**
 * Competitor watch: pure parsers and diffs for competitor sitemaps, feeds,
 * page-text snapshots, and ranking/backlink snapshots.
 *
 * No fetching here. Callers fetch only URLs the user supplied (a tracked
 * competitor's sitemap/RSS) and pass the text in. Parsing is deliberately
 * simple regex/string work — sitemap and feed XML are regular enough, and
 * this avoids an XML dependency.
 */

// ---------------------------------------------------------------------------
// XML helpers
// ---------------------------------------------------------------------------

const XML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

export function decodeXmlEntities(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      String.fromCodePoint(parseInt(dec, 10)),
    )
    .replace(
      /&(amp|lt|gt|quot|apos);/g,
      (_, name: string) => XML_ENTITIES[name] ?? `&${name};`,
    );
}

/** Inner text of the first `<tag>…</tag>` in a block, entities decoded. */
function tagText(block: string, tag: string): string | null {
  const match = new RegExp(
    `<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`,
    "i",
  ).exec(block);
  if (!match) return null;
  // Protect CDATA content (which may legitimately contain "<…>") while
  // stripping real markup tags from the rest.
  const cdata: string[] = [];
  const withoutCdata = match[1].replace(
    /<!\[CDATA\[([\s\S]*?)\]\]>/g,
    (_, inner: string) => `\u0000${cdata.push(inner) - 1}\u0000`,
  );
  const text = decodeXmlEntities(withoutCdata.replace(/<[^>]+>/g, ""))
    // oxlint-disable-next-line no-control-regex -- NUL placeholder for CDATA stash
    .replace(/\u0000(\d+)\u0000/g, (_, i: string) => cdata[Number(i)] ?? "")
    .trim();
  return text === "" ? null : text;
}

function blocks(xml: string, tag: string): string[] {
  return [
    ...xml.matchAll(
      new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "gi"),
    ),
  ].map((m) => m[1]);
}

// ---------------------------------------------------------------------------
// Sitemaps
// ---------------------------------------------------------------------------

export type SitemapEntry = { loc: string; lastmod: string | null };

export type ParsedSitemap = {
  kind: "urlset" | "sitemapindex" | "unknown";
  entries: SitemapEntry[];
};

export function parseSitemap(xml: string): ParsedSitemap {
  const isIndex = /<sitemapindex[\s>]/i.test(xml);
  const isUrlset = /<urlset[\s>]/i.test(xml);
  const kind = isIndex ? "sitemapindex" : isUrlset ? "urlset" : "unknown";

  const entryBlocks = blocks(xml, isIndex ? "sitemap" : "url");
  const sources = entryBlocks.length > 0 ? entryBlocks : [xml];
  const entries: SitemapEntry[] = [];
  for (const block of sources) {
    // In the no-block fallback there may be many <loc>s in one source.
    const locs =
      entryBlocks.length > 0
        ? [tagText(block, "loc")]
        : [...block.matchAll(/<loc(?:\s[^>]*)?>([\s\S]*?)<\/loc>/gi)].map(
            (m) => decodeXmlEntities(m[1]).trim() || null,
          );
    for (const loc of locs) {
      if (loc) {
        entries.push({
          loc,
          lastmod: entryBlocks.length > 0 ? tagText(block, "lastmod") : null,
        });
      }
    }
  }
  return { kind, entries };
}

export type SitemapDiff = {
  added: SitemapEntry[];
  removed: SitemapEntry[];
  /** Present in both, but lastmod changed (both sides must have one). */
  changed: { loc: string; prevLastmod: string; nextLastmod: string }[];
  unchangedCount: number;
};

export function diffSitemaps(
  prev: SitemapEntry[],
  next: SitemapEntry[],
): SitemapDiff {
  const prevByLoc = new Map(prev.map((e) => [e.loc, e]));
  const nextByLoc = new Map(next.map((e) => [e.loc, e]));
  const added = next.filter((e) => !prevByLoc.has(e.loc));
  const removed = prev.filter((e) => !nextByLoc.has(e.loc));
  const changed: SitemapDiff["changed"] = [];
  let unchangedCount = 0;
  for (const entry of next) {
    const before = prevByLoc.get(entry.loc);
    if (!before) continue;
    if (before.lastmod && entry.lastmod && before.lastmod !== entry.lastmod) {
      changed.push({
        loc: entry.loc,
        prevLastmod: before.lastmod,
        nextLastmod: entry.lastmod,
      });
    } else {
      unchangedCount += 1;
    }
  }
  return { added, removed, changed, unchangedCount };
}

// ---------------------------------------------------------------------------
// RSS / Atom feeds
// ---------------------------------------------------------------------------

export type FeedItem = {
  title: string;
  link: string;
  publishedAt: string | null;
};

export function parseFeed(xml: string): FeedItem[] {
  const isAtom = /<feed[\s>]/i.test(xml) && !/<rss[\s>]/i.test(xml);
  const itemBlocks = blocks(xml, isAtom ? "entry" : "item");
  const items: FeedItem[] = [];
  for (const block of itemBlocks) {
    const title = tagText(block, "title") ?? "";
    let link = tagText(block, "link");
    if (!link) {
      // Atom: <link rel="alternate" href="…"/> (rel may be omitted).
      const links = [...block.matchAll(/<link\s[^>]*href="([^"]+)"[^>]*>/gi)];
      const alternate = links.find((m) => /rel="alternate"/i.test(m[0]));
      const chosen = alternate ?? links[0];
      link = chosen ? decodeXmlEntities(chosen[1]).trim() : null;
    }
    if (!link) continue;
    const publishedAt =
      tagText(block, "pubDate") ??
      tagText(block, "published") ??
      tagText(block, "updated") ??
      tagText(block, "dc:date");
    items.push({ title, link, publishedAt });
  }
  return items;
}

/** Feed items in `next` whose link was not in `prev` — i.e. new posts. */
export function newFeedItems(prev: FeedItem[], next: FeedItem[]): FeedItem[] {
  const seen = new Set(prev.map((i) => i.link));
  return next.filter((i) => !seen.has(i.link));
}

// ---------------------------------------------------------------------------
// Page-text snapshots (pricing pages, service pages, …)
// ---------------------------------------------------------------------------

export function normalizeText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line !== "")
    .join("\n");
}

/**
 * FNV-1a hash of the normalized text, hex. For change detection only —
 * not a cryptographic hash, never use it for security.
 */
export function hashText(text: string): string {
  const normalized = normalizeText(text);
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** Jaccard similarity of word sets, 0–1. Two empty texts are identical. */
export function textSimilarity(a: string, b: string): number {
  const words = (t: string) =>
    new Set(
      normalizeText(t)
        .toLowerCase()
        .split(/[^a-z0-9$%]+/)
        .filter(Boolean),
    );
  const setA = words(a);
  const setB = words(b);
  if (setA.size === 0 && setB.size === 0) return 1;
  let intersection = 0;
  for (const word of setA) if (setB.has(word)) intersection += 1;
  return intersection / (setA.size + setB.size - intersection);
}

export type TextSnapshotDiff = {
  changed: boolean;
  prevHash: string;
  nextHash: string;
  similarity: number;
  addedLines: string[];
  removedLines: string[];
  addedLineCount: number;
  removedLineCount: number;
};

const MAX_SUMMARY_LINES = 20;

export function diffTextSnapshots(
  prev: string,
  next: string,
): TextSnapshotDiff {
  const prevLines = normalizeText(prev).split("\n").filter(Boolean);
  const nextLines = normalizeText(next).split("\n").filter(Boolean);
  const prevSet = new Set(prevLines);
  const nextSet = new Set(nextLines);
  const added = nextLines.filter((l) => !prevSet.has(l));
  const removed = prevLines.filter((l) => !nextSet.has(l));
  const prevHash = hashText(prev);
  const nextHash = hashText(next);
  return {
    changed: prevHash !== nextHash,
    prevHash,
    nextHash,
    similarity: textSimilarity(prev, next),
    addedLines: added.slice(0, MAX_SUMMARY_LINES),
    removedLines: removed.slice(0, MAX_SUMMARY_LINES),
    addedLineCount: added.length,
    removedLineCount: removed.length,
  };
}

// ---------------------------------------------------------------------------
// Competitor snapshots (rankings + backlinks) and alert-worthy changes
// ---------------------------------------------------------------------------

export const competitorSnapshotSchema = z.object({
  domain: z.string().min(1),
  capturedAt: z.string().min(1),
  rankings: z
    .array(
      z.object({
        keyword: z.string().min(1),
        /** 1-based SERP position, null = not ranking in the checked depth. */
        position: z.number().int().positive().nullable(),
      }),
    )
    .default([]),
  referringDomains: z
    .array(
      z.object({
        domain: z.string().min(1),
        /** Authority score 0–100 (DR/DA/Open PageRank scaled), if known. */
        authority: z.number().min(0).max(100).nullable().default(null),
      }),
    )
    .default([]),
  backlinkCount: z.number().int().nonnegative().nullable().default(null),
  referringDomainCount: z.number().int().nonnegative().nullable().default(null),
  organicKeywords: z.number().int().nonnegative().nullable().default(null),
  estimatedTraffic: z.number().nonnegative().nullable().default(null),
});

export type CompetitorSnapshot = z.infer<typeof competitorSnapshotSchema>;

export type CompetitorAlert = {
  type:
    | "new-high-authority-referring-domain"
    | "entered-top-10"
    | "dropped-from-top-10"
    | "ranking-jump"
    | "ranking-drop"
    | "backlink-spike"
    | "backlink-drop"
    | "traffic-change";
  severity: "info" | "notable" | "major";
  message: string;
};

export type CompetitorDiffOptions = {
  /** Authority at/above which a new referring domain alerts. Default 50. */
  highAuthorityThreshold?: number;
  /** Position move (places) that counts as a jump/drop. Default 5. */
  rankingMoveThreshold?: number;
  /** Fractional backlink-count change that alerts. Default 0.2 (20%). */
  backlinkChangeRatio?: number;
  /** Fractional estimated-traffic change that alerts. Default 0.25. */
  trafficChangeRatio?: number;
};

export type CompetitorDiff = {
  domain: string;
  newReferringDomains: { domain: string; authority: number | null }[];
  lostReferringDomains: string[];
  rankingChanges: {
    keyword: string;
    prevPosition: number | null;
    nextPosition: number | null;
  }[];
  backlinkDelta: number | null;
  referringDomainDelta: number | null;
  alerts: CompetitorAlert[];
};

export function diffCompetitorSnapshots(
  prev: CompetitorSnapshot,
  next: CompetitorSnapshot,
  options: CompetitorDiffOptions = {},
): CompetitorDiff {
  const highAuthority = options.highAuthorityThreshold ?? 50;
  const rankingMove = options.rankingMoveThreshold ?? 5;
  const backlinkRatio = options.backlinkChangeRatio ?? 0.2;
  const trafficRatio = options.trafficChangeRatio ?? 0.25;
  const alerts: CompetitorAlert[] = [];

  const prevDomains = new Set(
    prev.referringDomains.map((d) => d.domain.toLowerCase()),
  );
  const nextDomains = new Set(
    next.referringDomains.map((d) => d.domain.toLowerCase()),
  );
  const newReferringDomains = next.referringDomains.filter(
    (d) => !prevDomains.has(d.domain.toLowerCase()),
  );
  const lostReferringDomains = prev.referringDomains
    .filter((d) => !nextDomains.has(d.domain.toLowerCase()))
    .map((d) => d.domain);

  for (const d of newReferringDomains) {
    if (d.authority !== null && d.authority >= highAuthority) {
      alerts.push({
        type: "new-high-authority-referring-domain",
        severity: d.authority >= 80 ? "major" : "notable",
        message: `${next.domain} gained a link from ${d.domain} (authority ${d.authority})`,
      });
    }
  }

  const prevRankings = new Map(
    prev.rankings.map((r) => [r.keyword, r.position]),
  );
  const rankingChanges: CompetitorDiff["rankingChanges"] = [];
  for (const ranking of next.rankings) {
    if (!prevRankings.has(ranking.keyword)) continue;
    const prevPosition = prevRankings.get(ranking.keyword) ?? null;
    const nextPosition = ranking.position;
    if (prevPosition === nextPosition) continue;
    rankingChanges.push({
      keyword: ranking.keyword,
      prevPosition,
      nextPosition,
    });
    const wasTop10 = prevPosition !== null && prevPosition <= 10;
    const isTop10 = nextPosition !== null && nextPosition <= 10;
    if (!wasTop10 && isTop10) {
      alerts.push({
        type: "entered-top-10",
        severity: "notable",
        message: `${next.domain} entered the top 10 for "${ranking.keyword}" (#${nextPosition})`,
      });
    } else if (wasTop10 && !isTop10) {
      alerts.push({
        type: "dropped-from-top-10",
        severity: "info",
        message: `${next.domain} dropped out of the top 10 for "${ranking.keyword}" (was #${prevPosition})`,
      });
    } else if (
      prevPosition !== null &&
      nextPosition !== null &&
      prevPosition - nextPosition >= rankingMove
    ) {
      alerts.push({
        type: "ranking-jump",
        severity: "info",
        message: `${next.domain} jumped #${prevPosition} → #${nextPosition} for "${ranking.keyword}"`,
      });
    } else if (
      prevPosition !== null &&
      nextPosition !== null &&
      nextPosition - prevPosition >= rankingMove
    ) {
      alerts.push({
        type: "ranking-drop",
        severity: "info",
        message: `${next.domain} fell #${prevPosition} → #${nextPosition} for "${ranking.keyword}"`,
      });
    }
  }

  // oxlint-disable-next-line unicorn/consistent-function-scoping -- local readability helper
  const delta = (a: number | null, b: number | null) =>
    a === null || b === null ? null : b - a;
  const backlinkDelta = delta(prev.backlinkCount, next.backlinkCount);
  const referringDomainDelta = delta(
    prev.referringDomainCount,
    next.referringDomainCount,
  );

  if (
    prev.backlinkCount !== null &&
    prev.backlinkCount > 0 &&
    backlinkDelta !== null &&
    Math.abs(backlinkDelta) / prev.backlinkCount >= backlinkRatio
  ) {
    alerts.push({
      type: backlinkDelta > 0 ? "backlink-spike" : "backlink-drop",
      severity: "notable",
      message: `${next.domain} backlinks ${prev.backlinkCount} → ${next.backlinkCount} (${backlinkDelta > 0 ? "+" : ""}${backlinkDelta})`,
    });
  }

  if (
    prev.estimatedTraffic !== null &&
    prev.estimatedTraffic > 0 &&
    next.estimatedTraffic !== null &&
    Math.abs(next.estimatedTraffic - prev.estimatedTraffic) /
      prev.estimatedTraffic >=
      trafficRatio
  ) {
    alerts.push({
      type: "traffic-change",
      severity: "notable",
      message: `${next.domain} estimated traffic ${prev.estimatedTraffic} → ${next.estimatedTraffic}`,
    });
  }

  return {
    domain: next.domain,
    newReferringDomains,
    lostReferringDomains,
    rankingChanges,
    backlinkDelta,
    referringDomainDelta,
    alerts,
  };
}

// ---------------------------------------------------------------------------
// Ad-library search URLs (construction only — no fetching, no scraping)
// ---------------------------------------------------------------------------

export type AdLibraryUrls = {
  meta: string;
  google: string;
  linkedin: string;
  tiktok: string;
};

/**
 * Public ad-transparency library search URLs for a competitor, for a human
 * to open. URL shapes are the libraries' public search URLs; verify them
 * occasionally — platforms move these without notice (LinkedIn/TikTok
 * especially).
 */
export function adLibraryUrls(input: {
  name?: string;
  domain?: string;
  country?: string;
}): AdLibraryUrls {
  const query = (input.name ?? input.domain ?? "").trim();
  const country = (input.country ?? "US").toUpperCase();
  const q = encodeURIComponent(query);
  return {
    meta: `https://www.facebook.com/ads/library/?active_status=all&ad_type=all&country=${country}&q=${q}&search_type=keyword_unordered`,
    google: `https://adstransparency.google.com/?region=${country}&query=${encodeURIComponent(input.domain ?? query)}`,
    linkedin: `https://www.linkedin.com/ad-library/search?accountName=${q}`,
    tiktok: `https://library.tiktok.com/ads?region=${country}&keyword=${q}`,
  };
}
