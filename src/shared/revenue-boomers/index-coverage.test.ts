import { describe, expect, it } from "vitest";
import {
  analyzeIndexCoverage,
  buildIndexNowPayloads,
  normalizeUrl,
} from "@/shared/revenue-boomers/index-coverage";

describe("normalizeUrl", () => {
  it("unifies casing, fragments, trailing slashes, ports, and query order", () => {
    expect(normalizeUrl("HTTPS://Example.COM/about/#team")).toBe(
      "https://example.com/about",
    );
    expect(normalizeUrl("https://example.com:443/about")).toBe(
      "https://example.com/about",
    );
    expect(normalizeUrl("https://example.com/p?b=2&a=1")).toBe(
      "https://example.com/p?a=1&b=2",
    );
    expect(normalizeUrl("https://example.com")).toBe("https://example.com/");
  });

  it("keeps scheme and www distinct, rejects non-URLs", () => {
    expect(normalizeUrl("http://example.com/a")).not.toBe(
      normalizeUrl("https://example.com/a"),
    );
    expect(normalizeUrl("https://www.example.com/a")).not.toBe(
      normalizeUrl("https://example.com/a"),
    );
    expect(normalizeUrl("not a url")).toBeNull();
    expect(normalizeUrl("mailto:hi@example.com")).toBeNull();
  });
});

describe("analyzeIndexCoverage", () => {
  it("diffs sitemap vs crawled vs indexed without format false-positives", () => {
    const report = analyzeIndexCoverage({
      sitemapUrls: [
        "https://example.com/",
        "https://example.com/about/",
        "https://example.com/services/",
        "https://example.com/new-page/",
      ],
      crawledUrls: [
        "https://example.com/",
        "https://example.com/about",
        "https://example.com/services/",
        "https://example.com/orphan/",
      ],
      indexedUrls: [
        "https://example.com/",
        "https://example.com/about/",
        "https://example.com/old-page/",
      ],
    });
    expect(report.missingFromIndex).toEqual([
      "https://example.com/new-page",
      "https://example.com/services",
    ]);
    expect(report.indexedNotInSitemap).toEqual([
      "https://example.com/old-page",
    ]);
    expect(report.inSitemapNotCrawled).toEqual([
      "https://example.com/new-page",
    ]);
    expect(report.crawledNotInSitemap).toEqual(["https://example.com/orphan"]);
    expect(report.indexedNotCrawled).toEqual(["https://example.com/old-page"]);
    expect(report.coverageRate).toBe(0.5);
    expect(report.counts.sitemap).toBe(4);
  });

  it("flags noindex and canonical conflicts", () => {
    const report = analyzeIndexCoverage({
      sitemapUrls: [
        "https://example.com/thanks/",
        "https://example.com/duplicate/",
        "https://example.com/main/",
      ],
      crawledUrls: [],
      indexedUrls: ["https://example.com/thanks/", "https://example.com/main/"],
      pages: [
        { url: "https://example.com/thanks/", noindex: true },
        {
          url: "https://example.com/duplicate/",
          canonical: "https://example.com/main/",
        },
        {
          url: "https://example.com/chain-a/",
          canonical: "https://example.com/chain-b/",
        },
        {
          url: "https://example.com/chain-b/",
          canonical: "https://example.com/main/",
        },
        {
          url: "https://example.com/to-noindex/",
          canonical: "https://example.com/thanks/",
        },
        // Self-canonical is healthy, not a conflict.
        {
          url: "https://example.com/main/",
          canonical: "https://example.com/main/",
        },
      ],
    });
    const types = report.conflicts.map((c) => `${c.url} ${c.type}`);
    expect(types).toContain("https://example.com/thanks noindex-in-sitemap");
    expect(types).toContain("https://example.com/thanks noindex-but-indexed");
    expect(types).toContain(
      "https://example.com/duplicate canonicalized-in-sitemap",
    );
    expect(types).toContain("https://example.com/chain-a canonical-chain");
    expect(types).toContain(
      "https://example.com/chain-a canonical-target-not-indexed",
    );
    expect(types).toContain(
      "https://example.com/to-noindex canonical-target-noindex",
    );
    expect(report.conflicts.some((c) => c.url.endsWith("/main"))).toBe(false);
  });

  it("does not invent indexed-set conflicts when no indexed data was given", () => {
    const report = analyzeIndexCoverage({
      sitemapUrls: ["https://example.com/a/"],
      crawledUrls: ["https://example.com/a/"],
      indexedUrls: [],
      pages: [
        { url: "https://example.com/a/", noindex: true },
        {
          url: "https://example.com/b/",
          canonical: "https://example.com/c/",
        },
      ],
    });
    const types = report.conflicts.map((c) => c.type);
    expect(types).toEqual(["noindex-in-sitemap"]);
    expect(report.coverageRate).toBe(0);
  });

  it("reports invalid URLs instead of diffing them", () => {
    const report = analyzeIndexCoverage({
      sitemapUrls: ["https://example.com/", "garbage"],
      crawledUrls: [],
      indexedUrls: ["https://example.com/"],
    });
    expect(report.invalidUrls).toEqual(["garbage"]);
    expect(report.coverageRate).toBe(1);
  });
});

describe("buildIndexNowPayloads", () => {
  const key = "a1b2c3d4e5f6";

  it("defaults the key location and strips scheme from the host", () => {
    const { payloads, droppedUrls } = buildIndexNowPayloads({
      host: "https://Example.com/",
      key,
      urls: ["https://example.com/a/", "https://example.com/b/"],
    });
    expect(droppedUrls).toEqual([]);
    expect(payloads).toHaveLength(1);
    expect(payloads[0].host).toBe("example.com");
    expect(payloads[0].keyLocation).toBe(`https://example.com/${key}.txt`);
    expect(payloads[0].urlList).toEqual([
      "https://example.com/a/",
      "https://example.com/b/",
    ]);
  });

  it("drops off-host and invalid URLs and dedupes", () => {
    const { payloads, droppedUrls } = buildIndexNowPayloads({
      host: "example.com",
      key,
      urls: [
        "https://example.com/a/",
        "https://example.com/a/",
        "https://sub.example.com/a/",
        "https://other.com/a/",
        "not-a-url",
      ],
    });
    expect(payloads[0].urlList).toEqual(["https://example.com/a/"]);
    expect(droppedUrls).toEqual([
      "https://sub.example.com/a/",
      "https://other.com/a/",
      "not-a-url",
    ]);
  });

  it("chunks at the 10,000 URL protocol cap", () => {
    const urls = Array.from(
      { length: 10_001 },
      (_, i) => `https://example.com/p-${i}/`,
    );
    const { payloads } = buildIndexNowPayloads({
      host: "example.com",
      key,
      urls,
    });
    expect(payloads).toHaveLength(2);
    expect(payloads[0].urlList).toHaveLength(10_000);
    expect(payloads[1].urlList).toHaveLength(1);
  });

  it("rejects bad keys and off-host key locations", () => {
    expect(() =>
      buildIndexNowPayloads({ host: "example.com", key: "short", urls: [] }),
    ).toThrow();
    expect(() =>
      buildIndexNowPayloads({
        host: "example.com",
        key,
        keyLocation: "https://other.com/key.txt",
        urls: ["https://example.com/a/"],
      }),
    ).toThrow();
    expect(
      buildIndexNowPayloads({ host: "example.com", key, urls: [] }).payloads,
    ).toEqual([]);
  });
});
