import { sort } from "remeda";
import { z } from "zod";

// Traffic potential: search volume x CTR(position), returned as a range.
//
// CTR studies disagree with each other by a lot, so a single point estimate
// would be a false promise. Every estimate here carries low / expected /
// high: low is the most pessimistic study, high the most optimistic, and
// expected is the curve the caller picked (blended by default).
//
// Curves are Dec 2026 research anchors, in percent CTR:
// - clean:      no SERP features competing for the click
// - blended:    average across real SERPs (the planning default)
// - aiOverview: an AI Overview sits above the organic results
// - awr:        Advanced Web Ranking's more conservative study

export type CtrCurveName = "clean" | "blended" | "aiOverview" | "awr";

/** [position, ctrPercent] anchors, ascending by position. */
export const CTR_CURVES: Record<
  CtrCurveName,
  ReadonlyArray<readonly [number, number]>
> = {
  clean: [
    [1, 39.8],
    [2, 18.7],
    [3, 10.2],
    [5, 5.1],
    [10, 1.6],
  ],
  blended: [
    [1, 27.6],
    [2, 15.8],
    [3, 11.0],
    [5, 6.3],
    [10, 2.4],
  ],
  aiOverview: [
    [1, 19.0],
    [2, 12.6],
    [3, 6.5],
    [5, 3.3],
    [10, 1.1],
  ],
  awr: [
    [1, 25.77],
    [2, 10.5],
    [3, 6.1],
    [10, 0.73],
  ],
};

const MAX_POSITION = 100;
/** CTR never quite reaches zero; floor the extrapolated tail here (percent). */
const MIN_CTR_PERCENT = 0.01;

/**
 * CTR (percent) at a position on one curve. Fractional positions (GSC
 * averages) and positions between anchors are log-linearly interpolated —
 * CTR decays roughly exponentially, so interpolating in log space tracks
 * the real curve better than a straight line. Beyond the last anchor the
 * final segment's slope is extrapolated, floored at MIN_CTR_PERCENT.
 * Positions below 1 clamp to the position-1 value.
 */
export function ctrAtPosition(curve: CtrCurveName, position: number): number {
  const anchors = CTR_CURVES[curve];
  const pos = Math.min(Math.max(position, 1), MAX_POSITION);
  const first = anchors[0];
  if (pos <= first[0]) return first[1];

  for (let i = 1; i < anchors.length; i++) {
    const [prevPos, prevCtr] = anchors[i - 1];
    const [nextPos, nextCtr] = anchors[i];
    if (pos === nextPos) return nextCtr;
    if (pos < nextPos) {
      const t = (pos - prevPos) / (nextPos - prevPos);
      return Math.exp(Math.log(prevCtr) + t * Math.log(nextCtr / prevCtr));
    }
  }

  // Tail beyond the last anchor: keep decaying at the last segment's rate.
  const [prevPos, prevCtr] = anchors[anchors.length - 2];
  const [lastPos, lastCtr] = anchors[anchors.length - 1];
  const slope = Math.log(lastCtr / prevCtr) / (lastPos - prevPos);
  return Math.max(lastCtr * Math.exp(slope * (pos - lastPos)), MIN_CTR_PERCENT);
}

// ---------------------------------------------------------------------------
// SERP layout factors
// ---------------------------------------------------------------------------

export interface SerpLayout {
  /** Ads sit above the organic results. */
  adsAbove?: boolean;
  /** An AI Overview sits above the organic results. */
  aiOverview?: boolean;
}

const ADS_ABOVE_FACTOR = 0.85;
const AI_OVERVIEW_FACTOR = 0.655;
/** Both features together suppress more than either alone (not a product). */
const ADS_AND_AI_FACTOR = 0.55;

/**
 * Multiplier for a SERP layout on top of a base curve. The aiOverview curve
 * already has the AI Overview suppression baked in, so the AI factor is not
 * applied again on top of it (that would double-count); with ads also
 * present only the ads factor remains.
 */
export function layoutFactor(curve: CtrCurveName, layout: SerpLayout): number {
  const aiAlreadyInCurve = curve === "aiOverview";
  if (layout.adsAbove && layout.aiOverview) {
    return aiAlreadyInCurve ? ADS_ABOVE_FACTOR : ADS_AND_AI_FACTOR;
  }
  if (layout.adsAbove) return ADS_ABOVE_FACTOR;
  if (layout.aiOverview) return aiAlreadyInCurve ? 1 : AI_OVERVIEW_FACTOR;
  return 1;
}

/** Layout-adjusted CTR (percent) at a position on one curve. */
export function expectedCtrPercent(
  curve: CtrCurveName,
  position: number,
  layout: SerpLayout = {},
): number {
  return ctrAtPosition(curve, position) * layoutFactor(curve, layout);
}

// ---------------------------------------------------------------------------
// Traffic potential ranges
// ---------------------------------------------------------------------------

export interface Range {
  low: number;
  expected: number;
  high: number;
}

export const trafficPotentialInputSchema = z.object({
  monthlyVolume: z.number().nonnegative(),
  /** Current or target position; fractional values are fine. */
  position: z.number().positive(),
  curve: z.enum(["clean", "blended", "aiOverview", "awr"]).default("blended"),
  layout: z
    .object({
      adsAbove: z.boolean().optional(),
      aiOverview: z.boolean().optional(),
    })
    .default({}),
  /** Fraction, 0..1. Revenue is only estimated when both revenue inputs set. */
  conversionRate: z.number().min(0).max(1).optional(),
  valuePerConversion: z.number().nonnegative().optional(),
  /** Site calibration from calibrateCtr(); 1 = trust the studies as-is. */
  calibrationFactor: z.number().positive().default(1),
});
export type TrafficPotentialInput = z.input<typeof trafficPotentialInputSchema>;

export interface TrafficPotential {
  ctrPercent: Range;
  clicksPerMonth: Range;
  /** Null unless conversionRate and valuePerConversion were both given. */
  revenuePerMonth: Range | null;
}

function scaleRange(range: Range, factor: number): Range {
  return {
    low: range.low * factor,
    expected: range.expected * factor,
    high: range.high * factor,
  };
}

/**
 * CTR range across the studies at one position. Low is the more pessimistic
 * of the awr / aiOverview curves, high is the clean curve. The studies come
 * from different methodologies and cross each other (blended beats clean
 * below position 2), so the chosen curve is folded into the range bounds to
 * keep low <= expected <= high always true.
 */
function ctrRange(
  curve: CtrCurveName,
  position: number,
  layout: SerpLayout,
  calibrationFactor: number,
): Range {
  const expected = expectedCtrPercent(curve, position, layout);
  const low = Math.min(
    expectedCtrPercent("awr", position, layout),
    expectedCtrPercent("aiOverview", position, layout),
    expected,
  );
  const high = Math.max(
    expectedCtrPercent("clean", position, layout),
    expected,
  );
  return scaleRange({ low, expected, high }, calibrationFactor);
}

/** Expected monthly clicks (and optionally revenue) as an honest range. */
export function trafficPotential(
  input: TrafficPotentialInput,
): TrafficPotential {
  const parsed = trafficPotentialInputSchema.parse(input);
  const ctrPercent = ctrRange(
    parsed.curve,
    parsed.position,
    parsed.layout,
    parsed.calibrationFactor,
  );
  const clicksPerMonth = scaleRange(ctrPercent, parsed.monthlyVolume / 100);
  const revenuePerMonth =
    parsed.conversionRate !== undefined &&
    parsed.valuePerConversion !== undefined
      ? scaleRange(
          clicksPerMonth,
          parsed.conversionRate * parsed.valuePerConversion,
        )
      : null;
  return { ctrPercent, clicksPerMonth, revenuePerMonth };
}

// ---------------------------------------------------------------------------
// Opportunity ranking
// ---------------------------------------------------------------------------

export const keywordOpportunityInputSchema = z.object({
  keyword: z.string().min(1),
  monthlyVolume: z.number().nonnegative(),
  /** Null when the keyword does not rank at all yet. */
  currentPosition: z.number().positive().nullable(),
  targetPosition: z.number().positive().optional(),
  curve: z.enum(["clean", "blended", "aiOverview", "awr"]).optional(),
  layout: z
    .object({
      adsAbove: z.boolean().optional(),
      aiOverview: z.boolean().optional(),
    })
    .optional(),
  conversionRate: z.number().min(0).max(1).optional(),
  valuePerConversion: z.number().nonnegative().optional(),
  calibrationFactor: z.number().positive().optional(),
});
export type KeywordOpportunityInput = z.infer<
  typeof keywordOpportunityInputSchema
>;

export interface KeywordOpportunity {
  keyword: string;
  monthlyVolume: number;
  currentPosition: number | null;
  targetPosition: number;
  currentClicksPerMonth: Range;
  targetClicksPerMonth: Range;
  /** Target minus current. Negative when already ranking past the target. */
  incrementalClicksPerMonth: Range;
  incrementalRevenuePerMonth: Range | null;
}

const ZERO_RANGE: Range = { low: 0, expected: 0, high: 0 };

/**
 * Rank keywords by the clicks gained moving from their current position to
 * a target position (default 3, the realistic planning goal). Sorted by
 * expected incremental clicks, biggest opportunity first.
 */
export function rankOpportunities(
  keywords: KeywordOpportunityInput[],
  options: { targetPosition?: number } = {},
): KeywordOpportunity[] {
  const parsed = z.array(keywordOpportunityInputSchema).parse(keywords);
  const defaultTarget = options.targetPosition ?? 3;

  const opportunities = parsed.map((kw) => {
    const targetPosition = kw.targetPosition ?? defaultTarget;
    const base = {
      monthlyVolume: kw.monthlyVolume,
      curve: kw.curve,
      layout: kw.layout,
      conversionRate: kw.conversionRate,
      valuePerConversion: kw.valuePerConversion,
      calibrationFactor: kw.calibrationFactor,
    };
    const target = trafficPotential({ ...base, position: targetPosition });
    const current =
      kw.currentPosition === null
        ? null
        : trafficPotential({ ...base, position: kw.currentPosition });

    const currentClicks = current?.clicksPerMonth ?? ZERO_RANGE;
    // Widest honest spread: worst target outcome minus best current outcome.
    const incrementalClicks: Range = {
      low: target.clicksPerMonth.low - currentClicks.high,
      expected: target.clicksPerMonth.expected - currentClicks.expected,
      high: target.clicksPerMonth.high - currentClicks.low,
    };
    const incrementalRevenue =
      target.revenuePerMonth !== null
        ? {
            low:
              target.revenuePerMonth.low -
              (current?.revenuePerMonth?.high ?? 0),
            expected:
              target.revenuePerMonth.expected -
              (current?.revenuePerMonth?.expected ?? 0),
            high:
              target.revenuePerMonth.high -
              (current?.revenuePerMonth?.low ?? 0),
          }
        : null;

    return {
      keyword: kw.keyword,
      monthlyVolume: kw.monthlyVolume,
      currentPosition: kw.currentPosition,
      targetPosition,
      currentClicksPerMonth: currentClicks,
      targetClicksPerMonth: target.clicksPerMonth,
      incrementalClicksPerMonth: incrementalClicks,
      incrementalRevenuePerMonth: incrementalRevenue,
    };
  });

  return sort(
    opportunities,
    (a, b) =>
      b.incrementalClicksPerMonth.expected -
      a.incrementalClicksPerMonth.expected,
  );
}

// ---------------------------------------------------------------------------
// GSC calibration
// ---------------------------------------------------------------------------

export const calibrationRowSchema = z.object({
  position: z.number().positive(),
  /** CTR as a fraction (0.05 = 5%), matching the Search Console API. */
  ctr: z.number().min(0).max(1),
  impressions: z.number().nonnegative().optional(),
});
export type CalibrationRow = z.infer<typeof calibrationRowSchema>;

export interface CtrCalibration {
  /** Multiply curve CTRs by this. Clamped to [0.1, 3] against noisy data. */
  factor: number;
  /** The unclamped observed/expected ratio. */
  rawFactor: number;
  rowsUsed: number;
  /** Impression-weighted observed CTR (fraction). */
  observedCtr: number;
  /** Impression-weighted blended-curve CTR at the same positions (fraction). */
  expectedCtr: number;
}

/**
 * How this site's real CTR compares to the blended curve, from Search
 * Console rows. Impression-weighted (total clicks / expected clicks), so a
 * handful of impressions at position 1 cannot swing the factor. Feed the
 * result back in as calibrationFactor so estimates reflect this site
 * (brand strength, snippet quality) instead of the average site.
 */
export function calibrateCtr(rows: CalibrationRow[]): CtrCalibration {
  const parsed = z.array(calibrationRowSchema).parse(rows);
  let weightedObserved = 0;
  let weightedExpected = 0;
  let totalWeight = 0;
  for (const row of parsed) {
    const weight = row.impressions ?? 1;
    if (weight === 0) continue;
    weightedObserved += weight * row.ctr;
    weightedExpected += weight * (ctrAtPosition("blended", row.position) / 100);
    totalWeight += weight;
  }
  if (totalWeight === 0 || weightedExpected === 0) {
    return {
      factor: 1,
      rawFactor: 1,
      rowsUsed: 0,
      observedCtr: 0,
      expectedCtr: 0,
    };
  }
  const rawFactor = weightedObserved / weightedExpected;
  return {
    factor: Math.min(Math.max(rawFactor, 0.1), 3),
    rawFactor,
    rowsUsed: parsed.filter((row) => (row.impressions ?? 1) > 0).length,
    observedCtr: weightedObserved / totalWeight,
    expectedCtr: weightedExpected / totalWeight,
  };
}
