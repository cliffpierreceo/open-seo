import { describe, expect, it } from "vitest";
import {
  adLibraryUrls,
  competitorSnapshotSchema,
  diffCompetitorSnapshots,
  diffSitemaps,
  diffTextSnapshots,
  hashText,
  newFeedItems,
  parseFeed,
  parseSitemap,
  textSimilarity,
} from "./competitor-watch";

const URLSET = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://rival.example/</loc><lastmod>2026-12-01</lastmod></url>
  <url><loc><![CDATA[https://rival.example/pricing?a=1&b=2]]></loc></url>
  <url><loc>https://rival.example/blog/seo-tips</loc><lastmod>2026-12-10T09:00:00Z</lastmod></url>
</urlset>`;

const SITEMAP_INDEX = `<?xml version="1.0"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sitemap><loc>https://rival.example/sitemap-pages.xml</loc><lastmod>2026-12-01</lastmod></sitemap>
  <sitemap><loc>https://rival.example/sitemap-blog.xml</loc></sitemap>
</sitemapindex>`;

describe("parseSitemap", () => {
  it("parses a urlset with CDATA and optional lastmod", () => {
    const parsed = parseSitemap(URLSET);
    expect(parsed.kind).toBe("urlset");
    expect(parsed.entries).toEqual([
      { loc: "https://rival.example/", lastmod: "2026-12-01" },
      { loc: "https://rival.example/pricing?a=1&b=2", lastmod: null },
      {
        loc: "https://rival.example/blog/seo-tips",
        lastmod: "2026-12-10T09:00:00Z",
      },
    ]);
  });

  it("parses a sitemapindex and decodes entities", () => {
    expect(parseSitemap(SITEMAP_INDEX).kind).toBe("sitemapindex");
    expect(parseSitemap(SITEMAP_INDEX).entries).toHaveLength(2);
    const entity = parseSitemap(
      "<urlset><url><loc>https://x.example/?a=1&amp;b=2</loc></url></urlset>",
    );
    expect(entity.entries[0].loc).toBe("https://x.example/?a=1&b=2");
  });
});

describe("diffSitemaps", () => {
  it("reports added, removed, and lastmod-changed URLs", () => {
    const prev = parseSitemap(URLSET).entries;
    const next = [
      { loc: "https://rival.example/", lastmod: "2026-12-12" },
      { loc: "https://rival.example/blog/new-post", lastmod: "2026-12-13" },
      {
        loc: "https://rival.example/blog/seo-tips",
        lastmod: "2026-12-10T09:00:00Z",
      },
    ];
    const diff = diffSitemaps(prev, next);
    expect(diff.added.map((e) => e.loc)).toEqual([
      "https://rival.example/blog/new-post",
    ]);
    expect(diff.removed.map((e) => e.loc)).toEqual([
      "https://rival.example/pricing?a=1&b=2",
    ]);
    expect(diff.changed).toEqual([
      {
        loc: "https://rival.example/",
        prevLastmod: "2026-12-01",
        nextLastmod: "2026-12-12",
      },
    ]);
    expect(diff.unchangedCount).toBe(1);
  });
});

const RSS = `<?xml version="1.0"?>
<rss version="2.0"><channel><title>Rival Blog</title>
<item><title>SEO Tips &amp; Tricks</title><link>https://rival.example/blog/seo-tips</link><pubDate>Wed, 10 Dec 2026 09:00:00 GMT</pubDate></item>
<item><title><![CDATA[New <Guide>]]></title><link>https://rival.example/blog/guide</link><pubDate>Fri, 12 Dec 2026 09:00:00 GMT</pubDate></item>
</channel></rss>`;

const ATOM = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom"><title>Rival</title>
<entry><title>Atom Post</title><link rel="self" href="https://rival.example/feed"/><link rel="alternate" href="https://rival.example/blog/atom-post"/><published>2026-12-11T09:00:00Z</published></entry>
</feed>`;

describe("parseFeed / newFeedItems", () => {
  it("parses RSS items", () => {
    expect(parseFeed(RSS)).toEqual([
      {
        title: "SEO Tips & Tricks",
        link: "https://rival.example/blog/seo-tips",
        publishedAt: "Wed, 10 Dec 2026 09:00:00 GMT",
      },
      {
        title: "New <Guide>",
        link: "https://rival.example/blog/guide",
        publishedAt: "Fri, 12 Dec 2026 09:00:00 GMT",
      },
    ]);
  });

  it("parses Atom entries, preferring rel=alternate", () => {
    expect(parseFeed(ATOM)).toEqual([
      {
        title: "Atom Post",
        link: "https://rival.example/blog/atom-post",
        publishedAt: "2026-12-11T09:00:00Z",
      },
    ]);
  });

  it("finds only new posts", () => {
    const prev = parseFeed(RSS).slice(0, 1);
    expect(newFeedItems(prev, parseFeed(RSS)).map((i) => i.link)).toEqual([
      "https://rival.example/blog/guide",
    ]);
  });
});

describe("text snapshots", () => {
  const pricingV1 = "Starter $99/mo\nGrowth $199/mo\nNo setup fee";
  const pricingV2 = "Starter $99/mo\nGrowth $249/mo\nNo setup fee";

  it("hash ignores whitespace-only differences", () => {
    expect(hashText("  Starter   $99/mo \n\n")).toBe(
      hashText("Starter $99/mo"),
    );
    expect(hashText(pricingV1)).not.toBe(hashText(pricingV2));
  });

  it("diffs changed lines with a similarity ratio", () => {
    const diff = diffTextSnapshots(pricingV1, pricingV2);
    expect(diff.changed).toBe(true);
    expect(diff.addedLines).toEqual(["Growth $249/mo"]);
    expect(diff.removedLines).toEqual(["Growth $199/mo"]);
    expect(diff.similarity).toBeGreaterThan(0.5);
    expect(diff.similarity).toBeLessThan(1);
    expect(diffTextSnapshots(pricingV1, pricingV1).changed).toBe(false);
    expect(textSimilarity("", "")).toBe(1);
  });
});

describe("diffCompetitorSnapshots", () => {
  const prev = competitorSnapshotSchema.parse({
    domain: "rival.example",
    capturedAt: "2026-12-01T00:00:00Z",
    rankings: [
      { keyword: "seo agency", position: 14 },
      { keyword: "seo services", position: 3 },
    ],
    referringDomains: [{ domain: "old.example", authority: 40 }],
    backlinkCount: 1000,
    referringDomainCount: 200,
    estimatedTraffic: 10000,
  });
  const next = competitorSnapshotSchema.parse({
    domain: "rival.example",
    capturedAt: "2026-12-14T00:00:00Z",
    rankings: [
      { keyword: "seo agency", position: 8 },
      { keyword: "seo services", position: 12 },
    ],
    referringDomains: [
      { domain: "old.example", authority: 40 },
      { domain: "bignews.example", authority: 85 },
      { domain: "small.example", authority: 10 },
    ],
    backlinkCount: 1400,
    referringDomainCount: 230,
    estimatedTraffic: 10500,
  });

  it("alerts on high-authority links, top-10 moves, and backlink spikes", () => {
    const diff = diffCompetitorSnapshots(prev, next);
    expect(diff.newReferringDomains.map((d) => d.domain)).toEqual([
      "bignews.example",
      "small.example",
    ]);
    expect(diff.backlinkDelta).toBe(400);
    const types = diff.alerts.map((a) => a.type);
    expect(types).toContain("new-high-authority-referring-domain");
    expect(types).toContain("entered-top-10");
    expect(types).toContain("dropped-from-top-10");
    expect(types).toContain("backlink-spike");
    expect(types).not.toContain("traffic-change");
    expect(
      diff.alerts.find((a) => a.type === "new-high-authority-referring-domain")
        ?.severity,
    ).toBe("major");
  });

  it("stays quiet when nothing alert-worthy changed", () => {
    const diff = diffCompetitorSnapshots(prev, prev);
    expect(diff.alerts).toEqual([]);
    expect(diff.rankingChanges).toEqual([]);
  });
});

describe("adLibraryUrls", () => {
  it("builds encoded library search URLs", () => {
    const urls = adLibraryUrls({
      name: "Rival SEO Co",
      domain: "rival.example",
    });
    expect(urls.meta).toContain("facebook.com/ads/library/");
    expect(urls.meta).toContain("q=Rival%20SEO%20Co");
    expect(urls.google).toContain("adstransparency.google.com");
    expect(urls.google).toContain("query=rival.example");
    expect(urls.linkedin).toContain("linkedin.com/ad-library/search");
    expect(urls.tiktok).toContain("library.tiktok.com/ads");
  });
});
