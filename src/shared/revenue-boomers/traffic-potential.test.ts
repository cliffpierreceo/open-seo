import { describe, expect, it } from "vitest";
import {
  calibrateCtr,
  ctrAtPosition,
  expectedCtrPercent,
  layoutFactor,
  rankOpportunities,
  trafficPotential,
} from "@/shared/revenue-boomers/traffic-potential";

describe("ctrAtPosition", () => {
  it("returns the anchor values exactly", () => {
    expect(ctrAtPosition("clean", 1)).toBe(39.8);
    expect(ctrAtPosition("blended", 3)).toBe(11.0);
    expect(ctrAtPosition("aiOverview", 10)).toBe(1.1);
    expect(ctrAtPosition("awr", 1)).toBe(25.77);
  });

  it("interpolates fractional and missing positions monotonically", () => {
    // Position 4 has no anchor on the blended curve (3 -> 5).
    const at3 = ctrAtPosition("blended", 3);
    const at4 = ctrAtPosition("blended", 4);
    const at45 = ctrAtPosition("blended", 4.5);
    const at5 = ctrAtPosition("blended", 5);
    expect(at4).toBeLessThan(at3);
    expect(at45).toBeLessThan(at4);
    expect(at5).toBeLessThan(at45);
    // Log interpolation: midpoint of 3 and 5 is the geometric mean.
    expect(at4).toBeCloseTo(Math.sqrt(11.0 * 6.3), 6);
  });

  it("decays through the tail beyond position 10 without going negative", () => {
    const at10 = ctrAtPosition("blended", 10);
    const at15 = ctrAtPosition("blended", 15);
    const at30 = ctrAtPosition("blended", 30);
    const at100 = ctrAtPosition("blended", 100);
    expect(at15).toBeLessThan(at10);
    expect(at30).toBeLessThan(at15);
    expect(at100).toBeGreaterThan(0);
    expect(at100).toBeLessThanOrEqual(at30);
  });

  it("clamps positions below 1 to the position-1 value", () => {
    expect(ctrAtPosition("clean", 0.4)).toBe(39.8);
  });
});

describe("layoutFactor", () => {
  it("applies ads and AI Overview suppression", () => {
    expect(layoutFactor("blended", {})).toBe(1);
    expect(layoutFactor("blended", { adsAbove: true })).toBe(0.85);
    expect(layoutFactor("blended", { aiOverview: true })).toBe(0.655);
    expect(layoutFactor("blended", { adsAbove: true, aiOverview: true })).toBe(
      0.55,
    );
  });

  it("does not double-count the AI Overview on the aiOverview curve", () => {
    expect(layoutFactor("aiOverview", { aiOverview: true })).toBe(1);
    expect(
      layoutFactor("aiOverview", { adsAbove: true, aiOverview: true }),
    ).toBe(0.85);
    expect(expectedCtrPercent("aiOverview", 1, { aiOverview: true })).toBe(
      19.0,
    );
  });
});

describe("trafficPotential", () => {
  it("returns an ordered low/expected/high range, never a point promise", () => {
    // Blended beats clean below position 2 in the source studies; the range
    // must still contain the expected value.
    for (const position of [1, 2, 3, 5, 8, 10, 15]) {
      const result = trafficPotential({ monthlyVolume: 10_000, position });
      expect(result.clicksPerMonth.low).toBeLessThanOrEqual(
        result.clicksPerMonth.expected,
      );
      expect(result.clicksPerMonth.expected).toBeLessThanOrEqual(
        result.clicksPerMonth.high,
      );
    }
  });

  it("computes clicks as volume x CTR and revenue from clicks", () => {
    const result = trafficPotential({
      monthlyVolume: 10_000,
      position: 1,
      conversionRate: 0.05,
      valuePerConversion: 200,
    });
    expect(result.ctrPercent.expected).toBe(27.6);
    expect(result.clicksPerMonth.expected).toBeCloseTo(2760, 6);
    expect(result.clicksPerMonth.high).toBeCloseTo(3980, 6); // clean curve
    expect(result.clicksPerMonth.low).toBeCloseTo(1900, 6); // aiOverview curve
    expect(result.revenuePerMonth?.expected).toBeCloseTo(2760 * 0.05 * 200, 6);
  });

  it("omits revenue unless both conversion inputs are given", () => {
    expect(
      trafficPotential({ monthlyVolume: 1000, position: 2 }).revenuePerMonth,
    ).toBeNull();
    expect(
      trafficPotential({
        monthlyVolume: 1000,
        position: 2,
        conversionRate: 0.1,
      }).revenuePerMonth,
    ).toBeNull();
  });

  it("applies layout suppression and calibration to the whole range", () => {
    const plain = trafficPotential({ monthlyVolume: 10_000, position: 1 });
    const suppressed = trafficPotential({
      monthlyVolume: 10_000,
      position: 1,
      layout: { adsAbove: true, aiOverview: true },
      calibrationFactor: 0.5,
    });
    expect(suppressed.clicksPerMonth.expected).toBeCloseTo(
      plain.clicksPerMonth.expected * 0.55 * 0.5,
      6,
    );
    expect(suppressed.clicksPerMonth.low).toBeLessThan(
      suppressed.clicksPerMonth.expected,
    );
  });

  it("rejects invalid input at the boundary", () => {
    expect(() =>
      trafficPotential({ monthlyVolume: -5, position: 1 }),
    ).toThrow();
    expect(() =>
      trafficPotential({ monthlyVolume: 100, position: 0 }),
    ).toThrow();
  });
});

describe("rankOpportunities", () => {
  it("sorts by expected incremental clicks to the target position", () => {
    const ranked = rankOpportunities([
      { keyword: "small", monthlyVolume: 500, currentPosition: 8 },
      { keyword: "big", monthlyVolume: 50_000, currentPosition: 9 },
      { keyword: "already first", monthlyVolume: 50_000, currentPosition: 1 },
      { keyword: "unranked", monthlyVolume: 5_000, currentPosition: null },
    ]);
    expect(ranked.map((r) => r.keyword)).toEqual([
      "big",
      "unranked",
      "small",
      "already first",
    ]);
    const unranked = ranked[1];
    expect(unranked.currentClicksPerMonth.expected).toBe(0);
    expect(unranked.incrementalClicksPerMonth.expected).toBe(
      unranked.targetClicksPerMonth.expected,
    );
    // Already past the default target of 3: no upside to chase.
    expect(ranked[3].incrementalClicksPerMonth.expected).toBeLessThan(0);
  });

  it("keeps incremental ranges ordered and carries revenue through", () => {
    const [top] = rankOpportunities(
      [
        {
          keyword: "kw",
          monthlyVolume: 10_000,
          currentPosition: 10,
          conversionRate: 0.02,
          valuePerConversion: 500,
        },
      ],
      { targetPosition: 1 },
    );
    expect(top.incrementalClicksPerMonth.low).toBeLessThanOrEqual(
      top.incrementalClicksPerMonth.expected,
    );
    expect(top.incrementalClicksPerMonth.expected).toBeLessThanOrEqual(
      top.incrementalClicksPerMonth.high,
    );
    expect(top.incrementalRevenuePerMonth?.expected).toBeCloseTo(
      top.incrementalClicksPerMonth.expected * 0.02 * 500,
      6,
    );
  });
});

describe("calibrateCtr", () => {
  it("returns 1 when the site matches the blended curve", () => {
    const result = calibrateCtr([
      { position: 1, ctr: 0.276, impressions: 1000 },
      { position: 3, ctr: 0.11, impressions: 500 },
    ]);
    expect(result.factor).toBeCloseTo(1, 6);
    expect(result.rowsUsed).toBe(2);
  });

  it("weights by impressions so tiny rows cannot swing the factor", () => {
    const result = calibrateCtr([
      { position: 1, ctr: 0.276, impressions: 100_000 },
      { position: 1, ctr: 1, impressions: 2 },
    ]);
    expect(result.factor).toBeCloseTo(1, 2);
  });

  it("clamps extreme factors and defaults to 1 with no usable rows", () => {
    const hot = calibrateCtr([{ position: 10, ctr: 0.9, impressions: 100 }]);
    expect(hot.rawFactor).toBeGreaterThan(3);
    expect(hot.factor).toBe(3);
    expect(calibrateCtr([]).factor).toBe(1);
    expect(
      calibrateCtr([{ position: 1, ctr: 0.5, impressions: 0 }]).factor,
    ).toBe(1);
  });
});
