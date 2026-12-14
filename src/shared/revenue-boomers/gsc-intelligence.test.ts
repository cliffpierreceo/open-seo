import { describe, expect, it } from "vitest";
import {
  buildRefreshQueue,
  ctrGaps,
  detectCannibalization,
  detectDecay,
  internalLinkRecommendations,
  strikingDistance,
  type GscRow,
  type PageLinkInput,
} from "@/shared/revenue-boomers/gsc-intelligence";

function row(overrides: Partial<GscRow>): GscRow {
  return {
    query: "seo services",
    page: "https://example.com/seo/",
    clicks: 100,
    impressions: 1000,
    ctr: 0.1,
    position: 3,
    ...overrides,
  };
}

describe("detectDecay", () => {
  it("flags clicks, impressions, and position drops past the thresholds", () => {
    const previous = [
      row({ query: "a", clicks: 200, impressions: 2000, position: 2 }),
      row({ query: "b", clicks: 50, impressions: 1000, position: 5 }),
      row({ query: "c", clicks: 80, impressions: 1000, position: 4 }),
      row({ query: "stable", clicks: 100, impressions: 1000, position: 3 }),
    ];
    const current = [
      row({ query: "a", clicks: 100, impressions: 1900, position: 2.2 }),
      row({ query: "b", clicks: 48, impressions: 500, position: 5.1 }),
      row({ query: "c", clicks: 78, impressions: 980, position: 8 }),
      row({ query: "stable", clicks: 105, impressions: 1010, position: 3 }),
    ];
    const decay = detectDecay(current, previous);
    expect(decay.map((d) => d.query)).toEqual(["a", "b", "c"]);
    expect(decay[0].reasons).toContain("clicks-drop");
    expect(decay[0].clicksChangePercent).toBe(-50);
    expect(decay[1].reasons).toContain("impressions-drop");
    expect(decay[2].reasons).toContain("position-drop");
    expect(decay[2].positionChange).toBe(4);
  });

  it("ignores small-volume noise and reports disappeared pairs", () => {
    const previous = [
      row({ query: "tiny", clicks: 4, impressions: 40 }),
      row({ query: "gone", clicks: 60, impressions: 800 }),
      row({ query: "gone-tiny", clicks: 2, impressions: 30 }),
    ];
    const current = [row({ query: "tiny", clicks: 1, impressions: 12 })];
    const decay = detectDecay(current, previous);
    expect(decay).toHaveLength(1);
    expect(decay[0].query).toBe("gone");
    expect(decay[0].reasons).toEqual(["disappeared"]);
    expect(decay[0].current).toBeNull();
  });

  it("rolls daily rows up before comparing periods", () => {
    const previous = [
      row({ clicks: 60, impressions: 600, position: 2, date: "2026-11-01" }),
      row({ clicks: 40, impressions: 400, position: 4, date: "2026-11-02" }),
    ];
    const current = [row({ clicks: 50, impressions: 1000, position: 3 })];
    const decay = detectDecay(current, previous);
    expect(decay).toHaveLength(1);
    expect(decay[0].previous.clicks).toBe(100);
    // Impression-weighted: (2*600 + 4*400) / 1000.
    expect(decay[0].previous.position).toBeCloseTo(2.8, 6);
  });
});

describe("detectCannibalization", () => {
  it("flags queries split across pages, sorted by impressions", () => {
    const current = [
      row({
        query: "split",
        page: "https://example.com/a/",
        clicks: 60,
        impressions: 1000,
      }),
      row({
        query: "split",
        page: "https://example.com/b/",
        clicks: 40,
        impressions: 800,
      }),
      row({
        query: "owned",
        page: "https://example.com/a/",
        clicks: 95,
        impressions: 1000,
      }),
      row({
        query: "owned",
        page: "https://example.com/c/",
        clicks: 5,
        impressions: 200,
      }),
      row({
        query: "solo",
        page: "https://example.com/a/",
        clicks: 50,
        impressions: 500,
      }),
      // A second page with negligible impressions is not really competing.
      row({
        query: "solo",
        page: "https://example.com/d/",
        clicks: 3,
        impressions: 5,
      }),
    ];
    const result = detectCannibalization(current);
    expect(result).toHaveLength(1);
    expect(result[0].query).toBe("split");
    expect(result[0].splitPercent).toBe(40);
    expect(result[0].pages[0].page).toBe("https://example.com/a/");
  });
});

describe("strikingDistance", () => {
  it("keeps positions 4-20 and ranks by potential clicks", () => {
    const current = [
      row({ query: "near", position: 5, impressions: 2000, clicks: 126 }),
      row({ query: "far-big", position: 12, impressions: 20_000, clicks: 100 }),
      row({
        query: "already-top",
        position: 2,
        impressions: 5000,
        clicks: 700,
      }),
      row({ query: "too-far", position: 35, impressions: 5000, clicks: 5 }),
      row({ query: "no-volume", position: 6, impressions: 20, clicks: 1 }),
    ];
    const result = strikingDistance(current);
    expect(result.map((r) => r.query)).toEqual(["far-big", "near"]);
    // 20k impressions moving 12 -> 3 at blended CTRs is worth ~2k clicks.
    expect(result[0].potentialClicks).toBeGreaterThan(1500);
    expect(result[0].targetPosition).toBe(3);
  });
});

describe("ctrGaps", () => {
  it("flags CTR far below the position's expected rate", () => {
    const current = [
      // Position 2 should earn ~15.8%; 3% is a snippet problem.
      row({
        query: "bad-snippet",
        position: 2,
        impressions: 10_000,
        clicks: 300,
      }),
      row({ query: "healthy", position: 2, impressions: 10_000, clicks: 1500 }),
      row({ query: "low-volume", position: 2, impressions: 50, clicks: 1 }),
    ];
    const result = ctrGaps(current);
    expect(result).toHaveLength(1);
    expect(result[0].query).toBe("bad-snippet");
    expect(result[0].ctrRatio).toBeCloseTo(0.03 / 0.158, 4);
    expect(result[0].missedClicks).toBeCloseTo(10_000 * (0.158 - 0.03), 4);
  });
});

describe("buildRefreshQueue", () => {
  it("combines signals per page into one scored list", () => {
    const previous = [
      row({
        query: "decaying",
        page: "https://example.com/old/",
        clicks: 300,
        impressions: 3000,
        position: 3,
      }),
    ];
    const current = [
      row({
        query: "decaying",
        page: "https://example.com/old/",
        clicks: 120,
        impressions: 2800,
        position: 6,
      }),
      row({
        query: "almost",
        page: "https://example.com/old/",
        clicks: 60,
        impressions: 2000,
        position: 7,
      }),
      row({
        query: "fine",
        page: "https://example.com/fine/",
        clicks: 500,
        impressions: 3000,
        position: 2,
      }),
    ];
    const queue = buildRefreshQueue(current, previous);
    expect(queue[0].page).toBe("https://example.com/old/");
    const types = queue[0].reasons.map((r) => r.type);
    expect(types).toContain("decay");
    expect(types).toContain("striking-distance");
    expect(queue[0].score).toBeGreaterThan(180); // 180 clicks lost, plus more
    expect(buildRefreshQueue(current, previous, { limit: 1 })).toHaveLength(1);
  });

  it("puts cannibalization on the runner-up page, not the winner", () => {
    const current = [
      row({
        query: "split",
        page: "https://example.com/winner/",
        clicks: 60,
        impressions: 1000,
        position: 3,
      }),
      row({
        query: "split",
        page: "https://example.com/loser/",
        clicks: 40,
        impressions: 900,
        position: 5,
      }),
    ];
    const queue = buildRefreshQueue(current, []);
    const loser = queue.find((q) => q.page === "https://example.com/loser/");
    expect(loser?.reasons.some((r) => r.type === "cannibalization")).toBe(true);
    const winner = queue.find((q) => q.page === "https://example.com/winner/");
    expect(
      winner?.reasons.some((r) => r.type === "cannibalization") ?? false,
    ).toBe(false);
  });
});

describe("internalLinkRecommendations", () => {
  const pages: PageLinkInput[] = [
    {
      url: "https://example.com/",
      title: "Example Agency",
      inlinks: 0,
      outlinks: 40,
      clicks: 900,
    },
    {
      url: "https://example.com/seo-services/",
      title: "SEO Services for Local Businesses",
      inlinks: 25,
      outlinks: 30,
      clicks: 800,
    },
    {
      url: "https://example.com/blog/seo-tips/",
      title: "Local SEO Tips That Work",
      inlinks: 12,
      outlinks: 8,
      clicks: 600,
    },
    {
      url: "https://example.com/services/local-seo/",
      title: "Local SEO Services",
      inlinks: 1,
      outlinks: 5,
      clicks: 700,
    },
    {
      url: "https://example.com/orphan-page/",
      title: "SEO Audits Explained",
      inlinks: 0,
      outlinks: 3,
      clicks: 50,
    },
    {
      url: "https://example.com/about/",
      title: "About Example Agency",
      inlinks: 20,
      outlinks: 10,
      clicks: 100,
    },
  ];

  it("finds orphans (homepage excluded) and low-inlink money pages", () => {
    const report = internalLinkRecommendations(pages);
    expect(report.orphans.map((p) => p.url)).toEqual([
      "https://example.com/orphan-page/",
    ]);
    expect(report.lowInlinkMoneyPages.map((p) => p.url)).toEqual([
      "https://example.com/services/local-seo/",
    ]);
    expect(report.lowInlinkMoneyPages[0].depth).toBe(2);
  });

  it("suggests high-traffic donors sharing title tokens", () => {
    const report = internalLinkRecommendations(pages);
    const toMoney = report.suggestions.filter(
      (s) => s.toUrl === "https://example.com/services/local-seo/",
    );
    expect(toMoney.length).toBeGreaterThan(0);
    // Strongest topical match first: shares "local", "seo", "services".
    expect(toMoney[0].fromUrl).toBe("https://example.com/seo-services/");
    expect(toMoney[0].sharedTokens).toEqual(["local", "seo", "services"]);
    expect(toMoney[0].reason).toBe("low-inlink-money-page");
    const toOrphan = report.suggestions.filter(
      (s) => s.toUrl === "https://example.com/orphan-page/",
    );
    expect(toOrphan.every((s) => s.reason === "orphan")).toBe(true);
    // No page ever links to itself.
    expect(report.suggestions.every((s) => s.fromUrl !== s.toUrl)).toBe(true);
  });

  it("does not match donors on site-name boilerplate tokens", () => {
    const many: PageLinkInput[] = [
      {
        url: "https://example.com/",
        title: "Example Agency",
        inlinks: 30,
        outlinks: 20,
        clicks: 500,
      },
      {
        url: "https://example.com/widgets/",
        title: "Widgets Compared | Example",
        inlinks: 15,
        outlinks: 6,
        clicks: 1000,
      },
      {
        url: "https://example.com/widget-care/",
        title: "Widget Care | Example",
        inlinks: 0,
        outlinks: 2,
        clicks: 10,
      },
      ...Array.from({ length: 7 }, (_, i) => ({
        url: `https://example.com/filler-${i}/`,
        title: `Filler${i} Topic | Example`,
        inlinks: 10,
        outlinks: 5,
        clicks: 10,
      })),
    ];
    const report = internalLinkRecommendations(many);
    const toOrphan = report.suggestions.filter(
      (s) => s.toUrl === "https://example.com/widget-care/",
    );
    // "example" is in every title, so it cannot be the match reason; the
    // widgets page shares no real token with "widget care" either.
    expect(toOrphan).toHaveLength(0);
  });
});
