import { describe, expect, it } from "vitest";
import type { FetchLike } from "./freeDataProviders";
import {
  getFirecrawlCrawlStatus,
  mapSiteWithFirecrawl,
  scrapeUrlWithFirecrawl,
  startFirecrawlCrawl,
} from "./firecrawlProvider";

type Call = { url: string; method?: string; body?: string };

function fakeFetch(
  handler: (call: Call) => { status?: number; body: unknown },
): { fetchFn: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetchFn: FetchLike = async (url, init) => {
    const call = { url, method: init?.method, body: init?.body };
    calls.push(call);
    const { status = 200, body } = handler(call);
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  };
  return { fetchFn, calls };
}

const env = { FIRECRAWL_API_KEY: "test-key" };

describe("firecrawl provider", () => {
  it("returns not-configured without a key and never fetches", async () => {
    const { fetchFn, calls } = fakeFetch(() => ({ body: {} }));
    const result = await scrapeUrlWithFirecrawl("https://example.com", {
      env: {},
      fetchFn,
    });
    expect(result.configured).toBe(false);
    expect(calls).toEqual([]);
  });

  it("scrapes one URL to markdown/metadata/links on the v2 API", async () => {
    const { fetchFn, calls } = fakeFetch(() => ({
      body: {
        success: true,
        data: {
          markdown: "# Hello",
          links: ["https://example.com/about"],
          metadata: {
            title: "Hello",
            description: "A page",
            sourceURL: "https://example.com/",
            statusCode: 200,
          },
        },
      },
    }));
    const result = await scrapeUrlWithFirecrawl("https://example.com", {
      env,
      fetchFn,
    });
    expect(calls[0].url).toBe("https://api.firecrawl.dev/v2/scrape");
    expect(JSON.parse(calls[0].body ?? "{}")).toMatchObject({
      url: "https://example.com/",
      formats: ["markdown", "links"],
      onlyMainContent: true,
    });
    expect(result).toMatchObject({
      configured: true,
      ok: true,
      data: {
        markdown: "# Hello",
        links: ["https://example.com/about"],
        metadata: { title: "Hello", statusCode: 200 },
      },
    });
  });

  it("rejects non-http(s) targets without fetching", async () => {
    const { fetchFn, calls } = fakeFetch(() => ({ body: {} }));
    const result = await scrapeUrlWithFirecrawl("file:///etc/passwd", {
      env,
      fetchFn,
    });
    expect(result).toMatchObject({ configured: true, ok: false });
    expect(calls).toEqual([]);
  });

  it("maps a site with an explicit clamped limit via a custom base URL", async () => {
    const { fetchFn, calls } = fakeFetch(() => ({
      body: {
        success: true,
        links: [
          { url: "https://example.com/", title: "Home" },
          "https://example.com/blog",
        ],
      },
    }));
    const result = await mapSiteWithFirecrawl("https://example.com", {
      env: { ...env, FIRECRAWL_BASE_URL: "http://firecrawl.internal:3002/v2/" },
      fetchFn,
      limit: 999_999,
    });
    expect(calls[0].url).toBe("http://firecrawl.internal:3002/v2/map");
    expect(JSON.parse(calls[0].body ?? "{}").limit).toBe(5000);
    expect(result).toMatchObject({
      configured: true,
      ok: true,
      data: [
        { url: "https://example.com/", title: "Home", description: null },
        { url: "https://example.com/blog", title: null, description: null },
      ],
    });
  });

  it("starts a crawl with a small explicit limit, never the API default", async () => {
    const { fetchFn, calls } = fakeFetch(() => ({
      body: {
        success: true,
        id: "job-1",
        url: "https://api.firecrawl.dev/v2/crawl/job-1",
      },
    }));
    const result = await startFirecrawlCrawl("https://example.com", {
      env,
      fetchFn,
    });
    expect(JSON.parse(calls[0].body ?? "{}").limit).toBe(25);
    expect(result).toMatchObject({
      configured: true,
      ok: true,
      data: { id: "job-1" },
    });
  });

  it("reads crawl status counters and pages", async () => {
    const { fetchFn, calls } = fakeFetch(() => ({
      body: {
        status: "completed",
        total: 2,
        completed: 2,
        creditsUsed: 2,
        data: [
          {
            markdown: "# A",
            metadata: { sourceURL: "https://example.com/a", statusCode: 200 },
          },
        ],
      },
    }));
    const result = await getFirecrawlCrawlStatus("job-1", { env, fetchFn });
    expect(calls[0]).toMatchObject({
      url: "https://api.firecrawl.dev/v2/crawl/job-1",
      method: "GET",
    });
    expect(result).toMatchObject({
      configured: true,
      ok: true,
      data: { status: "completed", creditsUsed: 2 },
    });
    if (result.configured && result.ok) {
      expect(result.data.pages[0].url).toBe("https://example.com/a");
    }
  });

  it("fails gracefully on HTTP errors and shape mismatches, without the key", async () => {
    const http = fakeFetch(() => ({ status: 402, body: {} }));
    const httpResult = await scrapeUrlWithFirecrawl("https://example.com", {
      env,
      fetchFn: http.fetchFn,
    });
    expect(httpResult).toMatchObject({ configured: true, ok: false });
    if (httpResult.configured && !httpResult.ok) {
      expect(httpResult.error).toContain("402");
      expect(httpResult.error).not.toContain("test-key");
    }

    const shape = fakeFetch(() => ({ body: { nope: true } }));
    const shapeResult = await mapSiteWithFirecrawl("https://example.com", {
      env,
      fetchFn: shape.fetchFn,
    });
    expect(shapeResult).toMatchObject({ configured: true, ok: false });
  });
});
