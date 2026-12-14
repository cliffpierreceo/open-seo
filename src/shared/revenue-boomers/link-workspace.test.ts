import { describe, expect, it } from "vitest";
import {
  diffBacklinkSnapshots,
  evaluatePlacement,
  GUEST_POST_SEED_SOURCES,
  guestPostSearchQueries,
  isTerminalLinkStage,
  LINK_PROSPECT_TYPES,
  LINK_STAGES,
  scoreLinkProspect,
  seedSourceFreshness,
  summarizeLinkPipeline,
} from "./link-workspace";

describe("link pipeline model", () => {
  it("covers every prospect type and stage exactly once", () => {
    expect(new Set(LINK_PROSPECT_TYPES.map((t) => t.id)).size).toBe(
      LINK_PROSPECT_TYPES.length,
    );
    expect(LINK_STAGES.map((s) => s.id)).toEqual([
      "prospect",
      "pitched",
      "follow-up",
      "draft",
      "placed",
      "live",
      "lost",
      "rejected",
    ]);
    expect(isTerminalLinkStage("lost")).toBe(true);
    expect(isTerminalLinkStage("live")).toBe(false);
  });

  it("summarizes pipeline counts including empty stages", () => {
    const counts = summarizeLinkPipeline([
      { stage: "prospect" },
      { stage: "prospect" },
      { stage: "live" },
    ]);
    expect(counts.prospect).toBe(2);
    expect(counts.live).toBe(1);
    expect(counts.rejected).toBe(0);
  });
});

describe("scoreLinkProspect", () => {
  it("scores a strong free dofollow prospect high", () => {
    const result = scoreLinkProspect({
      relevance: 9,
      topicalFit: 9,
      openPageRank: 7,
      trafficEstimateMonthly: 120_000,
      feeUsd: 0,
      linkPolicy: "dofollow",
      contactability: "public-email",
    });
    expect(result.score).toBeGreaterThanOrEqual(85);
    expect(result.grade).toBe("strong");
    expect(result.reasons).toContain("Dofollow link policy.");
    expect(result.reasons).toContain("Free placement.");
  });

  it("scores an irrelevant, expensive nofollow prospect low", () => {
    const result = scoreLinkProspect({
      relevance: 2,
      topicalFit: 1,
      openPageRank: 1,
      trafficEstimateMonthly: 100,
      feeUsd: 2000,
      linkPolicy: "nofollow",
      contactability: "none",
    });
    expect(result.score).toBeLessThan(35);
    expect(result.grade).toBe("weak");
    expect(result.reasons.some((r) => r.includes("Expensive"))).toBe(true);
    expect(result.reasons.some((r) => r.includes("No contact route"))).toBe(
      true,
    );
  });

  it("treats missing data as neutral and says what is unknown", () => {
    const unknown = scoreLinkProspect({});
    const knownBad = scoreLinkProspect({
      relevance: 0,
      topicalFit: 0,
      openPageRank: 0,
      trafficEstimateMonthly: 0,
      feeUsd: 5000,
      linkPolicy: "nofollow",
      contactability: "none",
    });
    expect(unknown.score).toBeGreaterThan(knownBad.score);
    expect(unknown.reasons.some((r) => r.includes("unknown"))).toBe(true);
  });

  it("breakdown sums to the score and stays within 0-100", () => {
    const result = scoreLinkProspect({
      relevance: 10,
      topicalFit: 10,
      openPageRank: 10,
      trafficEstimateMonthly: 5_000_000,
      feeUsd: 0,
      linkPolicy: "dofollow",
      contactability: "known-contact",
    });
    const sum = Object.values(result.breakdown).reduce((a, b) => a + b, 0);
    expect(Math.abs(sum - result.score)).toBeLessThanOrEqual(1);
    expect(result.score).toBeLessThanOrEqual(100);
  });
});

describe("evaluatePlacement", () => {
  it("calls a live dofollow indexable link ok", () => {
    const result = evaluatePlacement({
      status: 200,
      linkPresent: true,
      rel: null,
      anchor: "SEO services",
      indexable: true,
      expectedAnchor: "SEO services",
    });
    expect(result).toEqual({ verdict: "live", ok: true, issues: [] });
  });

  it("flags nofollow/sponsored rel as live but not ok", () => {
    const result = evaluatePlacement({
      status: 200,
      linkPresent: true,
      rel: "sponsored nofollow",
      anchor: "SEO services",
      indexable: true,
    });
    expect(result.verdict).toBe("live-nofollow");
    expect(result.ok).toBe(false);
  });

  it("distinguishes missing link, page error, redirect and unreachable", () => {
    expect(evaluatePlacement({ status: 200, linkPresent: false }).verdict).toBe(
      "missing-link",
    );
    expect(evaluatePlacement({ status: 404, linkPresent: false }).verdict).toBe(
      "page-error",
    );
    expect(evaluatePlacement({ status: 301, linkPresent: false }).verdict).toBe(
      "redirect",
    );
    expect(
      evaluatePlacement({ status: null, linkPresent: false }).verdict,
    ).toBe("unreachable");
  });

  it("flags noindex and anchor changes", () => {
    const noindex = evaluatePlacement({
      status: 200,
      linkPresent: true,
      anchor: "click here",
      indexable: false,
      expectedAnchor: "SEO services",
    });
    expect(noindex.verdict).toBe("live-not-indexable");
    expect(noindex.issues.some((i) => i.includes("Anchor changed"))).toBe(true);
  });
});

describe("diffBacklinkSnapshots", () => {
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- test fixture factory
  const entry = (
    sourceUrl: string,
    anchor: string,
    rel: string | null = null,
  ) => ({
    sourceUrl,
    targetUrl: "https://example.com/seo",
    anchor,
    rel,
  });

  it("reports new, lost, changed and unchanged links", () => {
    const before = [
      entry("https://a.com/post", "SEO agency"),
      entry("https://b.com/post", "SEO agency"),
      entry("https://c.com/post", "SEO agency"),
      entry("https://d.com/post", "SEO agency"),
    ];
    const after = [
      entry("https://a.com/post/", "SEO agency"), // trailing slash: same link
      entry("https://c.com/post", "best SEO agency"), // anchor changed
      entry("https://d.com/post", "SEO agency", "nofollow"), // rel changed
      entry("https://e.com/post", "SEO agency"), // new
    ];
    const diff = diffBacklinkSnapshots(before, after);
    expect(diff.added.map((e) => e.sourceUrl)).toEqual(["https://e.com/post"]);
    expect(diff.lost.map((e) => e.sourceUrl)).toEqual(["https://b.com/post"]);
    expect(diff.unchangedCount).toBe(1);
    expect(diff.changed).toHaveLength(2);
    expect(
      diff.changed.find((c) => c.after.sourceUrl.includes("c.com"))?.changes,
    ).toEqual(["anchor"]);
    expect(
      diff.changed.find((c) => c.after.sourceUrl.includes("d.com"))?.changes,
    ).toEqual(["rel"]);
  });

  it("treats rel token order and anchor case as unchanged", () => {
    const diff = diffBacklinkSnapshots(
      [entry("https://a.com/post", "SEO Agency", "nofollow sponsored")],
      [entry("https://a.com/post", "seo agency", "sponsored nofollow")],
    );
    expect(diff.unchangedCount).toBe(1);
    expect(diff.changed).toHaveLength(0);
  });
});

describe("guestPostSearchQueries", () => {
  it("generates operator queries for a niche, with optional location", () => {
    const queries = guestPostSearchQueries("home services", {
      location: "Las Vegas",
    });
    expect(queries).toContain('home services "write for us"');
    expect(queries.some((q) => q.includes("Las Vegas"))).toBe(true);
    expect(new Set(queries).size).toBe(queries.length);
  });

  it("returns nothing for an empty niche", () => {
    expect(guestPostSearchQueries("  ")).toEqual([]);
  });
});

describe("guest-post seed sources", () => {
  it("carries provenance and recheck dates, not guarantees", () => {
    expect(GUEST_POST_SEED_SOURCES.map((s) => s.id)).toEqual([
      "rankaim",
      "peplio",
      "happierleads",
    ]);
    for (const source of GUEST_POST_SEED_SOURCES) {
      expect(source.lastRechecked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(source.provenance.length).toBeGreaterThan(0);
      if (source.url) expect(source.url.startsWith("https://")).toBe(true);
      if (source.stillOpenCount != null)
        expect(source.stillOpenCount).toBeLessThanOrEqual(source.siteCount);
    }
    const rankaim = GUEST_POST_SEED_SOURCES[0];
    expect(rankaim.siteCount).toBe(42);
    expect(rankaim.lastRechecked).toBe("2026-12-04");
  });

  it("warns as a list ages past 45 and 90 days", () => {
    const source = { name: "Example list", lastRechecked: "2026-11-14" };
    expect(seedSourceFreshness(source, "2026-12-14").level).toBe("fresh");
    const aging = seedSourceFreshness(source, "2027-01-15");
    expect(aging.level).toBe("aging");
    expect(aging.warning).toContain("62 days ago");
    const stale = seedSourceFreshness(source, "2027-06-01");
    expect(stale.level).toBe("stale");
    expect(stale.warning).toContain("unverified");
  });
});
