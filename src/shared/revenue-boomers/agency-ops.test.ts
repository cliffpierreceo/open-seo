import { describe, expect, it } from "vitest";
import {
  annotationsForKeyword,
  attributeRevenue,
  canTransition,
  checklistProgress,
  contentPipelineCounts,
  formatAnnotation,
  generateBrandQueries,
  instantiateChecklist,
  isOverdue,
  revenuePerSession,
  transitionContentItem,
  typoDomains,
  type ContentItem,
} from "./agency-ops";

const item: ContentItem = { id: "1", title: "Guide", status: "idea" };

describe("content workflow", () => {
  it("moves one step forward, allows send-backs, blocks skips and un-publish", () => {
    expect(canTransition("idea", "brief")).toBe(true);
    expect(canTransition("idea", "draft")).toBe(false);
    expect(canTransition("review", "draft")).toBe(true);
    expect(canTransition("published", "draft")).toBe(false);
    expect(canTransition("draft", "draft")).toBe(false);
  });

  it("enforces author, distinct reviewer, and published URL", () => {
    expect(
      transitionContentItem({ ...item, status: "brief" }, "draft").ok,
    ).toBe(false);

    const draft: ContentItem = { ...item, status: "draft", author: "Sam" };
    const selfReview = transitionContentItem(draft, "review", {
      reviewer: "Sam",
    });
    expect(selfReview.ok).toBe(false);
    expect(selfReview.item.status).toBe("draft"); // unchanged on failure

    const inReview = transitionContentItem(draft, "review", { reviewer: "Jo" });
    expect(inReview.ok).toBe(true);

    const approved = transitionContentItem(inReview.item, "approved");
    expect(approved.ok).toBe(true);
    expect(transitionContentItem(approved.item, "published").ok).toBe(false);
    const published = transitionContentItem(approved.item, "published", {
      publishedUrl: "https://a.com/guide",
    });
    expect(published.ok).toBe(true);
    expect(published.item.publishedAt).toBeTruthy();
  });

  it("counts the pipeline and flags overdue unpublished items", () => {
    const items: ContentItem[] = [
      item,
      { id: "2", title: "B", status: "draft", dueDate: "2026-01-01" },
      { id: "3", title: "C", status: "published", dueDate: "2026-01-01" },
    ];
    expect(contentPipelineCounts(items)).toMatchObject({
      idea: 1,
      draft: 1,
      published: 1,
      review: 0,
    });
    expect(isOverdue(items[1], "2026-02-01")).toBe(true);
    expect(isOverdue(items[2], "2026-02-01")).toBe(false);
  });
});

describe("checklists", () => {
  it("instantiates templates as data and tracks progress", () => {
    for (const id of [
      "blog-publish",
      "link-placement-qa",
      "citation-claim",
      "monthly-client-report",
    ]) {
      const instance = instantiateChecklist(id);
      expect(instance.items.length).toBeGreaterThan(3);
      expect(checklistProgress(instance)).toMatchObject({
        done: 0,
        complete: false,
      });
    }
    const instance = instantiateChecklist("blog-publish");
    instance.items.forEach((i) => (i.done = true));
    expect(checklistProgress(instance)).toMatchObject({
      pct: 100,
      complete: true,
    });
    expect(() => instantiateChecklist("nope")).toThrow(/Unknown checklist/);
  });
});

describe("revenue attribution", () => {
  it("weights by lead quality and prefers GA4 total value", () => {
    const result = attributeRevenue([
      { name: "calls", count: 10, valuePerConversion: 200, leadQuality: 0.5 },
      { name: "forms", count: 4, totalValue: 1000 },
      { name: "junk", count: 5, valuePerConversion: 100, leadQuality: 2 },
    ]);
    expect(result.rows[0]).toMatchObject({
      grossValue: 2000,
      weightedValue: 1000,
    });
    expect(result.rows[1]).toMatchObject({
      grossValue: 1000,
      weightedValue: 1000,
    });
    // leadQuality clamps to 1.
    expect(result.rows[2].weightedValue).toBe(500);
    expect(result.totalWeightedValue).toBe(2500);
    expect(result.totalConversions).toBe(19);
    expect(revenuePerSession(2500, 1000)).toBe(2.5);
    expect(revenuePerSession(2500, 0)).toBeNull();
  });
});

describe("volatility annotations", () => {
  it("filters by keyword case-insensitively and formats", () => {
    const annotations = [
      {
        date: "2026-03-01",
        note: "Core update",
        affectedKeywords: ["SEO Las Vegas"],
        source: "Google",
      },
      {
        date: "2026-01-15",
        note: "Site migration",
        affectedKeywords: ["seo las vegas", "seo agency"],
      },
      { date: "2026-02-01", note: "Other", affectedKeywords: ["plumber"] },
    ];
    const mine = annotationsForKeyword(annotations, "seo las vegas");
    expect(mine.map((a) => a.date)).toEqual(["2026-01-15", "2026-03-01"]);
    expect(formatAnnotation(mine[1])).toContain(
      "2026-03-01 (Google): Core update",
    );
  });
});

describe("brand monitoring", () => {
  it("generates mention/review queries and typosquat domains", () => {
    const q = generateBrandQueries("Revenue Boomers", "revenueboomers.com");
    expect(q.mentions).toContain('"Revenue Boomers"');
    expect(q.mentions.some((m) => m.includes("-site:revenueboomers.com"))).toBe(
      true,
    );
    expect(q.reviews.some((r) => r.includes("trustpilot"))).toBe(true);
    expect(q.typosquatDomains).not.toContain("revenueboomers.com");
    expect(q.typosquatDomains.length).toBeGreaterThan(20);
  });

  it("typoDomains covers omission, transposition, hyphen, and TLD swaps", () => {
    const variants = typoDomains("https://www.example.com/path");
    expect(variants).toContain("exampe.com"); // omission of l... wait: example minus l
    expect(variants).toContain("exmaple.com"); // transposition
    expect(variants).toContain("exam-ple.com"); // hyphen
    expect(variants).toContain("example.net"); // TLD swap
    expect(variants).not.toContain("example.com");
    expect(new Set(variants).size).toBe(variants.length); // deduped
    expect(typoDomains("not-a-domain")).toEqual([]);
  });
});
