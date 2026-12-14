import { describe, expect, it } from "vitest";
import {
  buildClientReportHtml,
  buildClientReportMarkdown,
  escapeHtml,
  evaluateAlerts,
  formatDigest,
  type ClientReportInput,
} from "./reporting";

const report: ClientReportInput = {
  clientName: 'Acme <script>alert("x")</script> & Sons',
  period: "November 2026",
  preparedBy: "Revenue Boomers",
  rankings: [
    {
      keyword: "seo las vegas",
      position: 3,
      previousPosition: 7,
      searchVolume: 1000,
    },
    { keyword: "seo agency", position: null, previousPosition: 20 },
  ],
  trafficPotentialVsActual: { potentialClicks: 1000, actualClicks: 250 },
  workLog: {
    articlesPublished: [{ title: "Guide <b>one</b>", url: "https://a.com/1" }],
    linksPlaced: [
      { sourceUrl: "https://pub.com/a", targetUrl: "https://a.com/" },
    ],
    linksLost: [],
    citationsClaimed: [{ directory: "Yelp" }],
  },
  nextActions: ["Publish 4 articles", "Place 10 links"],
  competitorChanges: [
    { competitor: "Rival & Co", change: "Launched city pages" },
  ],
};

describe("escapeHtml", () => {
  it("escapes all five dangerous characters", () => {
    expect(escapeHtml(`<a href="x">&'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;",
    );
    expect(escapeHtml("plain text")).toBe("plain text");
  });
});

describe("client report", () => {
  it("markdown shows rankings, capture %, and work counts", () => {
    const md = buildClientReportMarkdown(report);
    expect(md).toContain("# SEO Report — Acme");
    expect(md).toContain("| seo las vegas | 3 | up 4 | 1000 |");
    expect(md).toContain("not ranking");
    expect(md).toContain("250 (25% captured)");
    expect(md).toContain("Articles published (1)");
    expect(md).toContain("- Publish 4 articles");
  });

  it("html is self-contained and escapes every user string", () => {
    const html = buildClientReportHtml(report);
    expect(html).toContain("<style>");
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("Guide &lt;b&gt;one&lt;/b&gt;");
    expect(html).toContain("Rival &amp; Co");
    expect(html).toContain("25% captured");
  });
});

describe("evaluateAlerts", () => {
  it("fires each rule with severity and dedupe keys, deduped", () => {
    const alerts = evaluateAlerts(
      {
        clientName: "Acme",
        rankings: [
          { keyword: "seo", previousPosition: 2, currentPosition: 12 },
          { keyword: "agency", previousPosition: 5, currentPosition: null },
          { keyword: "stable", previousPosition: 4, currentPosition: 5 },
        ],
        traffic: { previousClicks: 1000, currentClicks: 400 },
        indexedPages: { previous: 100, current: 80 },
        lostIndexUrls: ["https://a.com/x", "https://a.com/x"],
        placements: [
          {
            sourceUrl: "https://pub.com/a",
            previousStatus: "live",
            currentStatus: "lost",
          },
          {
            sourceUrl: "https://pub.com/b",
            previousStatus: "lost",
            currentStatus: "lost",
          },
        ],
        spend: { amount: 600 },
        sslExpiryDays: 2,
        domainExpiryDays: 20,
      },
      { spendThreshold: 500 },
    );
    const rules = alerts.map((a) => a.rule);
    expect(rules).toContain("rank-drop");
    expect(rules).toContain("traffic-drop");
    expect(rules).toContain("index-loss");
    expect(rules).toContain("placement-lost");
    expect(rules).toContain("spend-threshold");
    expect(rules).toContain("ssl-expiry");
    expect(rules).toContain("domain-expiry");
    // Duplicate lost URL collapses to one alert.
    expect(
      alerts.filter((a) => a.dedupeKey === "index-loss-url:https://a.com/x"),
    ).toHaveLength(1);
    // Critical first; dropped-out keyword and 2-day SSL are critical.
    expect(alerts[0].severity).toBe("critical");
    expect(alerts.find((a) => a.rule === "ssl-expiry")?.severity).toBe(
      "critical",
    );
    // Already-lost placement does not re-alert; stable keyword does not alert.
    expect(alerts.some((a) => a.message.includes("pub.com/b"))).toBe(false);
    expect(alerts.some((a) => a.message.includes('"stable"'))).toBe(false);
    // Every alert carries a dedupe key.
    expect(alerts.every((a) => a.dedupeKey.length > 0)).toBe(true);
  });

  it("stays quiet inside thresholds", () => {
    expect(
      evaluateAlerts({
        rankings: [{ keyword: "seo", previousPosition: 3, currentPosition: 5 }],
        traffic: { previousClicks: 1000, currentClicks: 950 },
        indexedPages: { previous: 100, current: 100 },
        sslExpiryDays: 90,
        domainExpiryDays: 200,
      }),
    ).toEqual([]);
  });
});

describe("formatDigest", () => {
  it("summarizes alerts and report in plain text", () => {
    const digest = formatDigest({
      title: "Weekly digest",
      period: "2026-W49",
      report,
      alerts: evaluateAlerts({
        clientName: "Acme",
        sslExpiryDays: 5,
      }),
    });
    expect(digest).toContain("Weekly digest — 2026-W49");
    expect(digest).toContain("[WARNING]");
    expect(digest).toContain("Keywords tracked: 2 (1 in top 10, 1 improved)");
    expect(digest).toContain("Next: Publish 4 articles");
  });
});
