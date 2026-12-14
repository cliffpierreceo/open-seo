import { describe, expect, it } from "vitest";
import type { FetchLike } from "./freeDataProviders";
import {
  getCommonCrawlCaptures,
  getCruxRecord,
  getPageSpeedInsights,
  getWaybackCaptures,
} from "./freeApiProviders";

type Call = { url: string; init?: Parameters<FetchLike>[1] };

function fakeFetch(
  handler: (url: string) => { status?: number; body: unknown },
): { fetchFn: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetchFn: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const { status = 200, body } = handler(url);
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async (): Promise<unknown> =>
        typeof body === "string" ? (JSON.parse(body) as unknown) : body,
      text: async () =>
        typeof body === "string" ? body : JSON.stringify(body),
    };
  };
  return { fetchFn, calls };
}

describe("getPageSpeedInsights", () => {
  it("calls keyless and maps scores, lab, and field data", async () => {
    const { fetchFn, calls } = fakeFetch(() => ({
      body: {
        lighthouseResult: {
          categories: {
            performance: { score: 0.87 },
            accessibility: { score: 0.92 },
            "best-practices": { score: 1 },
            seo: { score: null },
          },
          audits: {
            "largest-contentful-paint": { numericValue: 2100.5 },
            "first-contentful-paint": { numericValue: 900 },
            "total-blocking-time": { numericValue: 120 },
            "cumulative-layout-shift": { numericValue: 0.04 },
            "speed-index": { numericValue: 1800 },
          },
        },
        loadingExperience: {
          overall_category: "AVERAGE",
          metrics: {
            LARGEST_CONTENTFUL_PAINT_MS: { percentile: 2600 },
            CUMULATIVE_LAYOUT_SHIFT_SCORE: { percentile: 8 },
            INTERACTION_TO_NEXT_PAINT: { percentile: 190 },
          },
        },
      },
    }));
    const result = await getPageSpeedInsights("https://example.com/", {
      env: {},
      fetchFn,
    });
    const params = new URL(calls[0].url).searchParams;
    expect(params.has("key")).toBe(false);
    expect(params.get("strategy")).toBe("mobile");
    expect(params.getAll("category")).toEqual([
      "performance",
      "accessibility",
      "best-practices",
      "seo",
    ]);
    expect(result).toMatchObject({ configured: true, ok: true });
    if (result.configured && result.ok) {
      expect(result.data.keyUsed).toBe(false);
      expect(result.data.scores).toEqual({
        performance: 87,
        accessibility: 92,
        bestPractices: 100,
        seo: null,
      });
      expect(result.data.lab.lcpMs).toBe(2100.5);
      expect(result.data.lab.cls).toBe(0.04);
      expect(result.data.field).toEqual({
        overallCategory: "AVERAGE",
        lcpP75Ms: 2600,
        clsP75: 8,
        inpP75Ms: 190,
      });
    }
  });

  it("advises setting GOOGLE_PSI_API_KEY on a keyless 429", async () => {
    const { fetchFn } = fakeFetch(() => ({ status: 429, body: {} }));
    const result = await getPageSpeedInsights("https://example.com/", {
      env: {},
      fetchFn,
    });
    expect(result).toMatchObject({ configured: true, ok: false });
    if (result.configured && !result.ok) {
      expect(result.error).toContain("GOOGLE_PSI_API_KEY");
      expect(result.error).toContain("429");
    }
  });
});

describe("getCruxRecord", () => {
  it("returns not-configured guidance without a key and never fetches", async () => {
    const { fetchFn, calls } = fakeFetch(() => ({ body: {} }));
    const result = await getCruxRecord(
      { origin: "https://example.com" },
      { env: {}, fetchFn },
    );
    expect(result.configured).toBe(false);
    if (!result.configured) {
      expect(result.provider).toBe("crux");
      expect(result.guidance).toContain("PageSpeed Insights API");
      expect(result.guidance).toContain("Chrome UX Report API");
      expect(result.guidance).toContain("GOOGLE_PSI_API_KEY");
    }
    expect(calls).toEqual([]);
  });

  it("parses p75 metrics including string CLS and collection dates", async () => {
    const { fetchFn, calls } = fakeFetch(() => ({
      body: {
        record: {
          metrics: {
            largest_contentful_paint: { percentiles: { p75: 2400 } },
            cumulative_layout_shift: { percentiles: { p75: "0.05" } },
            interaction_to_next_paint: { percentiles: { p75: 175 } },
            first_contentful_paint: { percentiles: { p75: 1100 } },
            experimental_time_to_first_byte: { percentiles: { p75: 650 } },
          },
          collectionPeriod: {
            firstDate: { year: 2026, month: 11, day: 9 },
            lastDate: { year: 2026, month: 12, day: 6 },
          },
        },
      },
    }));
    const result = await getCruxRecord(
      { origin: "https://example.com", formFactor: "PHONE" },
      { env: { GOOGLE_PSI_API_KEY: "test-key" }, fetchFn },
    );
    expect(JSON.parse(calls[0].init?.body ?? "{}")).toEqual({
      origin: "https://example.com",
      formFactor: "PHONE",
    });
    expect(result).toMatchObject({ configured: true, ok: true });
    if (result.configured && result.ok) {
      expect(result.data.metrics).toEqual({
        lcpP75Ms: 2400,
        clsP75: 0.05,
        inpP75Ms: 175,
        fcpP75Ms: 1100,
        ttfbP75Ms: 650,
      });
      expect(result.data.collectionPeriod).toEqual({
        firstDate: "2026-11-09",
        lastDate: "2026-12-06",
      });
    }
  });
});

describe("getCommonCrawlCaptures", () => {
  it("uses the newest crawl from collinfo and parses NDJSON, skipping bad lines", async () => {
    const ndjson = [
      JSON.stringify({
        url: "https://example.com/",
        timestamp: "20261201000000",
        status: "200",
        mime: "text/html",
      }),
      "not json",
      JSON.stringify({
        url: "https://example.com/about",
        timestamp: "20261202000000",
      }),
    ].join("\n");
    const { fetchFn, calls } = fakeFetch((url) =>
      url.includes("collinfo.json")
        ? {
            body: [
              {
                id: "CC-MAIN-2026-49",
                name: "December 2026 Index",
                "cdx-api":
                  "https://index.commoncrawl.org/CC-MAIN-2026-49-index",
              },
            ],
          }
        : { body: ndjson },
    );
    const result = await getCommonCrawlCaptures("www.example.com", { fetchFn });
    const params = new URL(calls[1].url).searchParams;
    expect(params.get("url")).toBe("example.com/*");
    expect(params.get("output")).toBe("json");
    expect(result).toMatchObject({ configured: true, ok: true });
    if (result.configured && result.ok) {
      expect(result.data.crawlId).toBe("CC-MAIN-2026-49");
      expect(result.data.count).toBe(2);
      expect(result.data.captures[0]).toEqual({
        url: "https://example.com/",
        timestamp: "20261201000000",
        status: "200",
        mime: "text/html",
      });
      expect(result.data.captures[1].status).toBeNull();
    }
  });

  it("returns ok with zero captures on 404 for a given crawlId", async () => {
    const { fetchFn, calls } = fakeFetch(() => ({ status: 404, body: "" }));
    const result = await getCommonCrawlCaptures("https://example.com/page", {
      fetchFn,
      crawlId: "CC-MAIN-2026-49",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain(
      "https://index.commoncrawl.org/CC-MAIN-2026-49-index",
    );
    expect(result).toMatchObject({ configured: true, ok: true });
    if (result.configured && result.ok) {
      expect(result.data.count).toBe(0);
      expect(result.data.captures).toEqual([]);
    }
  });
});

describe("getWaybackCaptures", () => {
  it("skips the header row and builds snapshot URLs", async () => {
    const { fetchFn, calls } = fakeFetch(() => ({
      body: [
        ["timestamp", "original", "statuscode", "mimetype"],
        ["20261201000000", "https://example.com/", "200", "text/html"],
        ["20261101000000", "https://example.com/", "301", "text/html"],
      ],
    }));
    const result = await getWaybackCaptures("example.com", { fetchFn });
    const params = new URL(calls[0].url).searchParams;
    expect(params.get("fl")).toBe("timestamp,original,statuscode,mimetype");
    expect(params.get("limit")).toBe("-25");
    expect(result).toMatchObject({ configured: true, ok: true });
    if (result.configured && result.ok) {
      expect(result.data.count).toBe(2);
      expect(result.data.captures[0]).toEqual({
        timestamp: "20261201000000",
        original: "https://example.com/",
        statusCode: "200",
        mimeType: "text/html",
        snapshotUrl:
          "https://web.archive.org/web/20261201000000/https://example.com/",
      });
    }
  });

  it("clamps limits to 1..100 in request URLs", async () => {
    const wayback = fakeFetch(() => ({ body: [] }));
    await getWaybackCaptures("example.com", {
      fetchFn: wayback.fetchFn,
      limit: 500,
    });
    expect(new URL(wayback.calls[0].url).searchParams.get("limit")).toBe(
      "-100",
    );

    const commonCrawl = fakeFetch(() => ({ status: 404, body: "" }));
    await getCommonCrawlCaptures("example.com", {
      fetchFn: commonCrawl.fetchFn,
      limit: 0,
      crawlId: "CC-MAIN-2026-49",
    });
    expect(new URL(commonCrawl.calls[0].url).searchParams.get("limit")).toBe(
      "1",
    );
  });
});
