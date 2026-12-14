/* eslint-disable max-lines -- Revenue Boomers agency module: GSC analyses colocated to keep the fork surface isolated. */
import { sort } from "remeda";
import { z } from "zod";
import { ctrAtPosition } from "./traffic-potential";

// Search Console intelligence: pure functions over GSC rows (current period
// vs previous period) that surface what to fix next — decaying pages,
// cannibalized queries, striking-distance keywords, CTR gaps — plus a
// combined refresh queue and internal-link recommendations.
//
// ctr is a fraction (0.05 = 5%), matching the Search Console API. Where a
// row's ctr disagrees with clicks/impressions, clicks/impressions wins.

export const gscRowSchema = z.object({
  query: z.string(),
  page: z.string(),
  clicks: z.number().nonnegative(),
  impressions: z.number().nonnegative(),
  ctr: z.number().min(0).max(1),
  /** Average position. 0 means "no position data" and is ignored downstream. */
  position: z.number().nonnegative(),
  date: z.string().optional(),
});
export type GscRow = z.infer<typeof gscRowSchema>;

/** One query+page pair with daily rows rolled up. */
export interface AggregatedRow {
  query: string;
  page: string;
  clicks: number;
  impressions: number;
  ctr: number;
  /** Impression-weighted average position; 0 when no row had one. */
  position: number;
}

function aggregate(rows: GscRow[]): AggregatedRow[] {
  const byKey = new Map<
    string,
    AggregatedRow & { positionWeight: number; positionSum: number }
  >();
  for (const row of rows) {
    const key = `${row.query}\n${row.page}`;
    let entry = byKey.get(key);
    if (!entry) {
      entry = {
        query: row.query,
        page: row.page,
        clicks: 0,
        impressions: 0,
        ctr: 0,
        position: 0,
        positionWeight: 0,
        positionSum: 0,
      };
      byKey.set(key, entry);
    }
    entry.clicks += row.clicks;
    entry.impressions += row.impressions;
    if (row.position > 0) {
      const weight = Math.max(row.impressions, 1);
      entry.positionSum += row.position * weight;
      entry.positionWeight += weight;
    }
  }
  return [...byKey.values()].map((entry) => ({
    query: entry.query,
    page: entry.page,
    clicks: entry.clicks,
    impressions: entry.impressions,
    ctr: entry.impressions > 0 ? entry.clicks / entry.impressions : 0,
    position:
      entry.positionWeight > 0 ? entry.positionSum / entry.positionWeight : 0,
  }));
}

function parseRows(rows: GscRow[]): AggregatedRow[] {
  return aggregate(z.array(gscRowSchema).parse(rows));
}

function keyOf(row: AggregatedRow): string {
  return `${row.query}\n${row.page}`;
}

function percentChange(current: number, previous: number): number | null {
  return previous > 0 ? ((current - previous) / previous) * 100 : null;
}

// ---------------------------------------------------------------------------
// Decay detection
// ---------------------------------------------------------------------------

export interface DecayOptions {
  /** Flag when clicks fall at least this percent. Default 30. */
  clicksDropPercent?: number;
  /** Flag when impressions fall at least this percent. Default 30. */
  impressionsDropPercent?: number;
  /** Flag when average position worsens by at least this many spots. Default 3. */
  positionDrop?: number;
  /** Ignore clicks-drop below this previous-period click volume. Default 10. */
  minPreviousClicks?: number;
  /** Ignore impressions/position drops below this volume. Default 100. */
  minPreviousImpressions?: number;
}

export type DecayReason =
  | "clicks-drop"
  | "impressions-drop"
  | "position-drop"
  | "disappeared";

export interface DecayEntry {
  query: string;
  page: string;
  reasons: DecayReason[];
  previous: AggregatedRow;
  /** Null when the query+page vanished from the current period. */
  current: AggregatedRow | null;
  clicksChange: number;
  clicksChangePercent: number | null;
  impressionsChangePercent: number | null;
  /** Positive means worse. Null when either period lacks position data. */
  positionChange: number | null;
}

function findDecay(
  current: AggregatedRow[],
  previous: AggregatedRow[],
  options: DecayOptions,
): DecayEntry[] {
  const clicksDropPercent = options.clicksDropPercent ?? 30;
  const impressionsDropPercent = options.impressionsDropPercent ?? 30;
  const positionDrop = options.positionDrop ?? 3;
  const minPreviousClicks = options.minPreviousClicks ?? 10;
  const minPreviousImpressions = options.minPreviousImpressions ?? 100;

  const currentByKey = new Map(current.map((row) => [keyOf(row), row]));
  const entries: DecayEntry[] = [];

  for (const prev of previous) {
    const curr = currentByKey.get(keyOf(prev)) ?? null;
    const reasons: DecayReason[] = [];
    const clicksPct = percentChange(curr?.clicks ?? 0, prev.clicks);
    const impressionsPct = percentChange(
      curr?.impressions ?? 0,
      prev.impressions,
    );
    const positionChange =
      curr && curr.position > 0 && prev.position > 0
        ? curr.position - prev.position
        : null;

    if (!curr) {
      if (
        prev.clicks >= minPreviousClicks ||
        prev.impressions >= minPreviousImpressions
      ) {
        reasons.push("disappeared");
      }
    } else {
      if (
        prev.clicks >= minPreviousClicks &&
        clicksPct !== null &&
        clicksPct <= -clicksDropPercent
      ) {
        reasons.push("clicks-drop");
      }
      if (
        prev.impressions >= minPreviousImpressions &&
        impressionsPct !== null &&
        impressionsPct <= -impressionsDropPercent
      ) {
        reasons.push("impressions-drop");
      }
      // A slide from 25 to 30 costs nothing; only flag drops that started
      // somewhere clicks actually happen.
      if (
        prev.impressions >= minPreviousImpressions &&
        prev.position > 0 &&
        prev.position <= 20 &&
        positionChange !== null &&
        positionChange >= positionDrop
      ) {
        reasons.push("position-drop");
      }
    }

    if (reasons.length > 0) {
      entries.push({
        query: prev.query,
        page: prev.page,
        reasons,
        previous: prev,
        current: curr,
        clicksChange: (curr?.clicks ?? 0) - prev.clicks,
        clicksChangePercent: clicksPct,
        impressionsChangePercent: impressionsPct,
        positionChange,
      });
    }
  }

  return sort(entries, (a, b) => a.clicksChange - b.clicksChange);
}

/** Query+page pairs losing clicks, impressions, or position period over period. */
export function detectDecay(
  currentRows: GscRow[],
  previousRows: GscRow[],
  options: DecayOptions = {},
): DecayEntry[] {
  return findDecay(parseRows(currentRows), parseRows(previousRows), options);
}

// ---------------------------------------------------------------------------
// Cannibalization
// ---------------------------------------------------------------------------

export interface CannibalizationOptions {
  /** A page needs at least this many impressions to count as competing. Default 10. */
  minPageImpressions?: number;
  /** Flag when the runner-up page takes at least this share. Default 20 (%). */
  minSecondSharePercent?: number;
}

export interface CannibalizedQuery {
  query: string;
  totalClicks: number;
  totalImpressions: number;
  pages: Array<{
    page: string;
    clicks: number;
    impressions: number;
    position: number;
    /** Share of the query's clicks (impressions when clicks are 0), percent. */
    sharePercent: number;
  }>;
  /** Percent of clicks NOT going to the top page. Higher = worse split. */
  splitPercent: number;
}

function findCannibalization(
  current: AggregatedRow[],
  options: CannibalizationOptions,
): CannibalizedQuery[] {
  const minPageImpressions = options.minPageImpressions ?? 10;
  const minSecondSharePercent = options.minSecondSharePercent ?? 20;

  const byQuery = new Map<string, AggregatedRow[]>();
  for (const row of current) {
    if (row.impressions < minPageImpressions) continue;
    const group = byQuery.get(row.query) ?? [];
    group.push(row);
    byQuery.set(row.query, group);
  }

  const results: CannibalizedQuery[] = [];
  for (const [query, rows] of byQuery) {
    if (rows.length < 2) continue;
    const totalClicks = rows.reduce((sum, r) => sum + r.clicks, 0);
    const totalImpressions = rows.reduce((sum, r) => sum + r.impressions, 0);
    const shareOf = (row: AggregatedRow) =>
      totalClicks > 0
        ? (row.clicks / totalClicks) * 100
        : (row.impressions / totalImpressions) * 100;

    const pages = sort(
      rows.map((row) => ({
        page: row.page,
        clicks: row.clicks,
        impressions: row.impressions,
        position: row.position,
        sharePercent: shareOf(row),
      })),
      (a, b) => b.sharePercent - a.sharePercent,
    );

    if (pages[1].sharePercent < minSecondSharePercent) continue;
    results.push({
      query,
      totalClicks,
      totalImpressions,
      pages,
      splitPercent: 100 - pages[0].sharePercent,
    });
  }

  return sort(results, (a, b) => b.totalImpressions - a.totalImpressions);
}

/** Queries where two or more of your own pages split the clicks. */
export function detectCannibalization(
  currentRows: GscRow[],
  options: CannibalizationOptions = {},
): CannibalizedQuery[] {
  return findCannibalization(parseRows(currentRows), options);
}

// ---------------------------------------------------------------------------
// Striking distance
// ---------------------------------------------------------------------------

export interface StrikingDistanceOptions {
  /** Default 4. */
  minPosition?: number;
  /** Default 20. */
  maxPosition?: number;
  /** Position to model moving up to. Default 3. */
  targetPosition?: number;
  /** Default 50 impressions in the period. */
  minImpressions?: number;
}

export interface StrikingDistanceEntry {
  query: string;
  page: string;
  position: number;
  impressions: number;
  clicks: number;
  ctr: number;
  /**
   * Extra clicks per period (same length as the input rows) if this moved
   * to the target position, at blended-curve CTRs.
   */
  potentialClicks: number;
  targetPosition: number;
}

function findStrikingDistance(
  current: AggregatedRow[],
  options: StrikingDistanceOptions,
): StrikingDistanceEntry[] {
  const minPosition = options.minPosition ?? 4;
  const maxPosition = options.maxPosition ?? 20;
  const targetPosition = options.targetPosition ?? 3;
  const minImpressions = options.minImpressions ?? 50;
  const targetCtr = ctrAtPosition("blended", targetPosition);

  const entries = current
    .filter(
      (row) =>
        row.position >= minPosition &&
        row.position <= maxPosition &&
        row.impressions >= minImpressions,
    )
    .map((row) => ({
      query: row.query,
      page: row.page,
      position: row.position,
      impressions: row.impressions,
      clicks: row.clicks,
      ctr: row.ctr,
      potentialClicks:
        (row.impressions *
          Math.max(targetCtr - ctrAtPosition("blended", row.position), 0)) /
        100,
      targetPosition,
    }))
    .filter((entry) => entry.potentialClicks > 0);
  return sort(entries, (a, b) => b.potentialClicks - a.potentialClicks);
}

/** Keywords ranked 4-20, sorted by the clicks a push to page one would win. */
export function strikingDistance(
  currentRows: GscRow[],
  options: StrikingDistanceOptions = {},
): StrikingDistanceEntry[] {
  return findStrikingDistance(parseRows(currentRows), options);
}

// ---------------------------------------------------------------------------
// CTR gaps
// ---------------------------------------------------------------------------

export interface CtrGapOptions {
  /** Default 100 impressions in the period. */
  minImpressions?: number;
  /** Only judge CTR where the curve is meaningful. Default 20. */
  maxPosition?: number;
  /** Flag when actual CTR is at most this fraction of expected. Default 0.5. */
  maxCtrRatio?: number;
}

export interface CtrGapEntry {
  query: string;
  page: string;
  position: number;
  impressions: number;
  clicks: number;
  ctr: number;
  /** Blended-curve CTR at this position (fraction). */
  expectedCtr: number;
  /** Actual / expected. 0.4 means earning 40% of the clicks the rank deserves. */
  ctrRatio: number;
  /** Clicks per period left on the table vs the expected CTR. */
  missedClicks: number;
}

function findCtrGaps(
  current: AggregatedRow[],
  options: CtrGapOptions,
): CtrGapEntry[] {
  const minImpressions = options.minImpressions ?? 100;
  const maxPosition = options.maxPosition ?? 20;
  const maxCtrRatio = options.maxCtrRatio ?? 0.5;

  const entries = current
    .filter(
      (row) =>
        row.impressions >= minImpressions &&
        row.position > 0 &&
        row.position <= maxPosition,
    )
    .map((row) => {
      const expectedCtr = ctrAtPosition("blended", row.position) / 100;
      return {
        query: row.query,
        page: row.page,
        position: row.position,
        impressions: row.impressions,
        clicks: row.clicks,
        ctr: row.ctr,
        expectedCtr,
        ctrRatio: expectedCtr > 0 ? row.ctr / expectedCtr : 1,
        missedClicks: row.impressions * Math.max(expectedCtr - row.ctr, 0),
      };
    })
    .filter((entry) => entry.ctrRatio <= maxCtrRatio);
  return sort(entries, (a, b) => b.missedClicks - a.missedClicks);
}

/** Rankings whose CTR is far below what the position should earn — title/meta work. */
export function ctrGaps(
  currentRows: GscRow[],
  options: CtrGapOptions = {},
): CtrGapEntry[] {
  return findCtrGaps(parseRows(currentRows), options);
}

// ---------------------------------------------------------------------------
// Refresh queue
// ---------------------------------------------------------------------------

export type RefreshReasonType =
  | "decay"
  | "striking-distance"
  | "ctr-gap"
  | "cannibalization";

export interface RefreshReason {
  type: RefreshReasonType;
  query: string;
  detail: string;
  /** Clicks per period this signal puts at stake. */
  clicksAtStake: number;
}

export interface RefreshQueueEntry {
  page: string;
  /**
   * Sum of clicks at stake across signals. A priority score in click units,
   * not a forecast — one query can legitimately raise several signals.
   */
  score: number;
  reasons: RefreshReason[];
}

export interface RefreshQueueOptions {
  limit?: number;
  decay?: DecayOptions;
  strikingDistance?: StrikingDistanceOptions;
  ctrGap?: CtrGapOptions;
  cannibalization?: CannibalizationOptions;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/**
 * One scored work list per page, combining decay, striking distance, CTR
 * gaps, and cannibalization. Pages with several problems float to the top.
 */
export function buildRefreshQueue(
  currentRows: GscRow[],
  previousRows: GscRow[],
  options: RefreshQueueOptions = {},
): RefreshQueueEntry[] {
  const current = parseRows(currentRows);
  const previous = parseRows(previousRows);
  const byPage = new Map<string, RefreshQueueEntry>();
  const add = (page: string, reason: RefreshReason) => {
    let entry = byPage.get(page);
    if (!entry) {
      entry = { page, score: 0, reasons: [] };
      byPage.set(page, entry);
    }
    entry.score += reason.clicksAtStake;
    entry.reasons.push(reason);
  };

  for (const entry of findDecay(current, previous, options.decay ?? {})) {
    const clicksLost = Math.max(-entry.clicksChange, 0);
    // Impressions lost would have earned clicks at the old position's CTR.
    const impressionsLost = Math.max(
      entry.previous.impressions - (entry.current?.impressions ?? 0),
      0,
    );
    const impliedLost =
      entry.previous.position > 0
        ? (impressionsLost *
            ctrAtPosition("blended", entry.previous.position)) /
          100
        : 0;
    const pct =
      entry.clicksChangePercent !== null
        ? ` (${round1(entry.clicksChangePercent)}%)`
        : "";
    add(entry.page, {
      type: "decay",
      query: entry.query,
      detail:
        entry.current === null
          ? `Disappeared for "${entry.query}" after ${entry.previous.clicks} clicks last period`
          : `Clicks ${entry.previous.clicks} -> ${entry.current.clicks}${pct} for "${entry.query}"`,
      clicksAtStake: Math.max(clicksLost, impliedLost),
    });
  }

  for (const entry of findStrikingDistance(
    current,
    options.strikingDistance ?? {},
  )) {
    add(entry.page, {
      type: "striking-distance",
      query: entry.query,
      detail: `Position ${round1(entry.position)} for "${entry.query}" (${entry.impressions} impressions); reaching ${entry.targetPosition} is worth ~${Math.round(entry.potentialClicks)} clicks/period`,
      clicksAtStake: entry.potentialClicks,
    });
  }

  for (const entry of findCtrGaps(current, options.ctrGap ?? {})) {
    add(entry.page, {
      type: "ctr-gap",
      query: entry.query,
      detail: `CTR ${round1(entry.ctr * 100)}% vs ${round1(entry.expectedCtr * 100)}% expected at position ${round1(entry.position)} for "${entry.query}"`,
      clicksAtStake: entry.missedClicks,
    });
  }

  for (const entry of findCannibalization(
    current,
    options.cannibalization ?? {},
  )) {
    // The winner keeps the query; every runner-up page is a consolidation
    // or differentiation candidate, staking the clicks it splits away.
    for (const page of entry.pages.slice(1)) {
      add(page.page, {
        type: "cannibalization",
        query: entry.query,
        detail: `Splits "${entry.query}" with ${entry.pages[0].page} (${round1(page.sharePercent)}% of clicks)`,
        clicksAtStake: page.clicks,
      });
    }
  }

  const queue = sort([...byPage.values()], (a, b) => b.score - a.score);
  return options.limit !== undefined ? queue.slice(0, options.limit) : queue;
}

// ---------------------------------------------------------------------------
// Internal-link recommendations
// ---------------------------------------------------------------------------

export const pageLinkInputSchema = z.object({
  url: z.string().min(1),
  title: z.string(),
  /** Internal links pointing at this page. */
  inlinks: z.number().int().nonnegative(),
  /** Internal links leaving this page. */
  outlinks: z.number().int().nonnegative(),
  /** Search clicks in the period; marks money pages and strong donors. */
  clicks: z.number().nonnegative(),
});
export type PageLinkInput = z.infer<typeof pageLinkInputSchema>;

export interface InternalLinkOptions {
  /** At or below this many inlinks counts as under-linked. Default 2. */
  lowInlinks?: number;
  /** Clicks needed to count as a money page. Default: median page clicks. */
  moneyPageMinClicks?: number;
  /** Clicks needed to donate a link. Default: median page clicks. */
  donorMinClicks?: number;
  maxSuggestionsPerPage?: number;
  maxSuggestions?: number;
}

export interface InternalLinkSuggestion {
  fromUrl: string;
  toUrl: string;
  sharedTokens: string[];
  donorClicks: number;
  reason: "orphan" | "low-inlink-money-page";
}

export interface InternalLinkReport {
  /** No internal links at all (homepage excluded). Sorted by clicks desc. */
  orphans: PageLinkInput[];
  /**
   * High-click pages with few inlinks — including orphans, since an orphan
   * money page is the most urgent fix. `deep` marks 3+ path segments.
   */
  lowInlinkMoneyPages: Array<PageLinkInput & { depth: number; deep: boolean }>;
  /** High-traffic donor -> under-linked target, matched by title overlap. */
  suggestions: InternalLinkSuggestion[];
}

const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "your",
  "you",
  "our",
  "are",
  "how",
  "what",
  "best",
  "top",
  "near",
  "from",
  "that",
  "this",
  "into",
  "guide",
]);

function titleTokens(title: string): Set<string> {
  const tokens = new Set<string>();
  for (const token of title.toLowerCase().split(/[^a-z0-9]+/)) {
    if (token.length < 3 || STOPWORDS.has(token)) continue;
    if (/^\d+$/.test(token)) continue;
    tokens.add(token);
  }
  return tokens;
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url.split(/[?#]/)[0];
  }
}

function depthOf(url: string): number {
  return pathOf(url).split("/").filter(Boolean).length;
}

function median(values: number[]): number {
  if (values.length === 0) return Number.POSITIVE_INFINITY;
  const sorted = sort(values, (a, b) => a - b);
  return sorted[Math.max(Math.ceil(sorted.length * 0.5) - 1, 0)];
}

export function internalLinkRecommendations(
  pages: PageLinkInput[],
  options: InternalLinkOptions = {},
): InternalLinkReport {
  const parsed = z.array(pageLinkInputSchema).parse(pages);
  const lowInlinks = options.lowInlinks ?? 2;
  const maxPerPage = options.maxSuggestionsPerPage ?? 5;
  const maxSuggestions = options.maxSuggestions ?? 100;
  const medianClicks = median(parsed.map((p) => p.clicks));
  const moneyMinClicks = options.moneyPageMinClicks ?? medianClicks;
  const donorMinClicks = options.donorMinClicks ?? medianClicks;

  const orphans = sort(
    parsed.filter((p) => p.inlinks === 0 && depthOf(p.url) > 0),
    (a, b) => b.clicks - a.clicks,
  );

  const lowInlinkMoneyPages = sort(
    parsed
      .filter(
        (p) =>
          depthOf(p.url) > 0 &&
          p.clicks > 0 &&
          p.clicks >= moneyMinClicks &&
          p.inlinks <= lowInlinks,
      )
      .map((p) => ({ ...p, depth: depthOf(p.url), deep: depthOf(p.url) >= 3 })),
    (a, b) => b.clicks - a.clicks,
  );

  // Tokens in most titles are boilerplate (the site name), not topical
  // signal — drop them before matching donors to targets. Needs a minimum
  // sample before frequency means anything.
  const tokensByUrl = new Map(parsed.map((p) => [p.url, titleTokens(p.title)]));
  if (parsed.length >= 8) {
    const frequency = new Map<string, number>();
    for (const tokens of tokensByUrl.values()) {
      for (const token of tokens) {
        frequency.set(token, (frequency.get(token) ?? 0) + 1);
      }
    }
    for (const tokens of tokensByUrl.values()) {
      for (const token of tokens) {
        if ((frequency.get(token) ?? 0) > parsed.length / 2) {
          tokens.delete(token);
        }
      }
    }
  }

  const donors = parsed.filter(
    (p) => p.clicks > 0 && p.clicks >= donorMinClicks,
  );
  const targets: Array<{
    page: PageLinkInput;
    reason: InternalLinkSuggestion["reason"];
  }> = [];
  const targeted = new Set<string>();
  for (const orphan of orphans) {
    targets.push({ page: orphan, reason: "orphan" });
    targeted.add(orphan.url);
  }
  for (const money of lowInlinkMoneyPages) {
    if (targeted.has(money.url)) continue;
    targets.push({ page: money, reason: "low-inlink-money-page" });
    targeted.add(money.url);
  }

  const suggestions: InternalLinkSuggestion[] = [];
  for (const { page: target, reason } of targets) {
    if (suggestions.length >= maxSuggestions) break;
    const targetTokens = tokensByUrl.get(target.url) ?? new Set<string>();
    const candidates = sort(
      donors
        .filter((donor) => donor.url !== target.url)
        .map((donor) => ({
          donor,
          shared: [...(tokensByUrl.get(donor.url) ?? [])].filter((t) =>
            targetTokens.has(t),
          ),
        }))
        .filter((c) => c.shared.length > 0),
      (a, b) =>
        b.shared.length - a.shared.length ||
        b.donor.clicks - a.donor.clicks ||
        a.donor.outlinks - b.donor.outlinks,
    ).slice(0, maxPerPage);
    for (const { donor, shared } of candidates) {
      if (suggestions.length >= maxSuggestions) break;
      suggestions.push({
        fromUrl: donor.url,
        toUrl: target.url,
        sharedTokens: sort(shared, (x, y) => x.localeCompare(y)),
        donorClicks: donor.clicks,
        reason,
      });
    }
  }

  return { orphans, lowInlinkMoneyPages, suggestions };
}
