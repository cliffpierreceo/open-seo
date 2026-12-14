import { describe, expect, it } from "vitest";
import {
  checkBudget,
  estimateSerpCost,
  monthKey,
  selectSerpProvider,
  serpCacheDecision,
  spendAlertLevel,
  spendInMonth,
  type SerpSpendEntry,
} from "./serp-budget";

describe("estimateSerpCost", () => {
  it("prices DataForSEO standard, live, and PAA clicks", () => {
    expect(
      estimateSerpCost({ provider: "dataforseo", serpCount: 1000 }).totalUsd,
    ).toBe(0.6);
    expect(
      estimateSerpCost({
        provider: "dataforseo",
        serpCount: 1000,
        mode: "live",
      }).totalUsd,
    ).toBe(2);
    expect(
      estimateSerpCost({
        provider: "dataforseo",
        serpCount: 100,
        paaClicks: 200,
      }).totalUsd,
    ).toBe(0.09);
  });

  it("applies Serper free credits before $1/1000 pricing", () => {
    const withinFree = estimateSerpCost({
      provider: "serper",
      serpCount: 2000,
    });
    expect(withinFree.totalUsd).toBe(0);
    expect(withinFree.freeSerpsApplied).toBe(2000);
    const pastFree = estimateSerpCost({
      provider: "serper",
      serpCount: 3000,
      serperFreeCreditsRemaining: 2500,
    });
    expect(pastFree.freeSerpsApplied).toBe(2500);
    expect(pastFree.totalUsd).toBe(0.5);
  });
});

const ENTRIES: SerpSpendEntry[] = [
  {
    clientId: "acme",
    provider: "dataforseo",
    amountUsd: 12.5,
    occurredAt: "2026-12-03T10:00:00Z",
  },
  {
    clientId: "acme",
    provider: "serper",
    amountUsd: 2.5,
    occurredAt: "2026-12-20T10:00:00Z",
  },
  {
    clientId: "acme",
    provider: "dataforseo",
    amountUsd: 99,
    occurredAt: "2026-11-30T10:00:00Z",
  },
  {
    clientId: "other",
    provider: "dataforseo",
    amountUsd: 50,
    occurredAt: "2026-12-05T10:00:00Z",
  },
];

describe("spend tracking and budget check", () => {
  it("sums only the client's spend in the month", () => {
    expect(monthKey("2026-12-03T10:00:00Z")).toBe("2026-12");
    expect(spendInMonth(ENTRIES, "acme", "2026-12")).toBe(15);
  });

  it("allows runs within the cap and blocks runs over it", () => {
    const now = new Date("2026-12-21T00:00:00Z");
    const ok = checkBudget({
      entries: ENTRIES,
      clientId: "acme",
      monthlyCapUsd: 20,
      estimatedCostUsd: 4,
      now,
    });
    expect(ok.allowed).toBe(true);
    expect(ok.spentUsd).toBe(15);
    expect(ok.remainingUsd).toBe(5);
    expect(ok.alertLevel).toBe("critical");

    const over = checkBudget({
      entries: ENTRIES,
      clientId: "acme",
      monthlyCapUsd: 20,
      estimatedCostUsd: 6,
      now,
    });
    expect(over.allowed).toBe(false);
    expect(over.alertLevel).toBe("exceeded");
  });

  it("treats a zero cap as no paid spend", () => {
    const check = checkBudget({
      entries: [],
      clientId: "acme",
      monthlyCapUsd: 0,
      estimatedCostUsd: 0.01,
      now: new Date("2026-12-21T00:00:00Z"),
    });
    expect(check.allowed).toBe(false);
    expect(check.utilization).toBe(Infinity);
  });

  it("maps utilization to alert levels", () => {
    expect(spendAlertLevel(0.4)).toBe("none");
    expect(spendAlertLevel(0.5)).toBe("half");
    expect(spendAlertLevel(0.8)).toBe("warning");
    expect(spendAlertLevel(0.95)).toBe("critical");
    expect(spendAlertLevel(1)).toBe("exceeded");
  });
});

describe("serpCacheDecision", () => {
  const now = new Date("2026-12-14T12:00:00Z");
  it("reuses cache inside the 12h TTL and refreshes after", () => {
    expect(
      serpCacheDecision({ cachedAt: "2026-12-14T06:00:00Z", now }).useCache,
    ).toBe(true);
    expect(
      serpCacheDecision({ cachedAt: "2026-12-13T23:00:00Z", now }).useCache,
    ).toBe(false);
    expect(serpCacheDecision({ cachedAt: null, now }).useCache).toBe(false);
  });
});

describe("selectSerpProvider", () => {
  const now = new Date("2026-12-21T00:00:00Z");
  const overBudget = checkBudget({
    entries: ENTRIES,
    clientId: "acme",
    monthlyCapUsd: 20,
    estimatedCostUsd: 6,
    now,
  });
  const withinBudget = checkBudget({
    entries: ENTRIES,
    clientId: "acme",
    monthlyCapUsd: 20,
    estimatedCostUsd: 1,
    now,
  });

  it("prefers DataForSEO, falls back to Serper, else none", () => {
    expect(
      selectSerpProvider({
        dataForSeoConfigured: true,
        serperConfigured: true,
        dataForSeoBudget: withinBudget,
      }).provider,
    ).toBe("dataforseo");
    expect(
      selectSerpProvider({
        dataForSeoConfigured: true,
        serperConfigured: true,
        dataForSeoBudget: overBudget,
        serperBudget: withinBudget,
      }).provider,
    ).toBe("serper");
    expect(
      selectSerpProvider({
        dataForSeoConfigured: false,
        serperConfigured: true,
      }).provider,
    ).toBe("serper");
    expect(
      selectSerpProvider({
        dataForSeoConfigured: false,
        serperConfigured: false,
      }).provider,
    ).toBeNull();
    expect(
      selectSerpProvider({
        dataForSeoConfigured: true,
        serperConfigured: false,
        dataForSeoBudget: overBudget,
      }).provider,
    ).toBeNull();
  });
});
