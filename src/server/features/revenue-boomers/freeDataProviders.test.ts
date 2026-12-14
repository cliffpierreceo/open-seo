import { describe, expect, it } from "vitest";
import {
  bingWmtHook,
  getKeywordVolumes,
  getOpenPageRank,
  linkIntersect,
  parseAhrefsCsv,
  parseBingWmtCsv,
  type FetchLike,
} from "./freeDataProviders";

function fakeFetch(
  handler: (url: string) => { status?: number; body: unknown },
): { fetchFn: FetchLike; calls: string[] } {
  const calls: string[] = [];
  const fetchFn: FetchLike = async (url) => {
    calls.push(url);
    const { status = 200, body } = handler(url);
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  };
  return { fetchFn, calls };
}

describe("getOpenPageRank", () => {
  it("returns not-configured without a key and never fetches", async () => {
    const { fetchFn, calls } = fakeFetch(() => ({ body: {} }));
    const result = await getOpenPageRank(["example.com"], { env: {}, fetchFn });
    expect(result.configured).toBe(false);
    expect(calls).toEqual([]);
  });

  it("batches at 100 domains per call and parses string numbers", async () => {
    const domains = Array.from({ length: 150 }, (_, i) => `d${i}.example`);
    const { fetchFn, calls } = fakeFetch((url) => {
      const requested = new URL(url).searchParams.getAll("domains[]");
      return {
        body: {
          response: requested.map((domain) => ({
            domain,
            page_rank_decimal: "5.25",
            rank: "12345",
          })),
        },
      };
    });
    const result = await getOpenPageRank(domains, {
      env: { OPEN_PAGERANK_API_KEY: "test-key" },
      fetchFn,
    });
    expect(calls).toHaveLength(2);
    expect(result).toMatchObject({ configured: true, ok: true });
    if (result.configured && result.ok) {
      expect(result.data).toHaveLength(150);
      expect(result.data[0]).toEqual({
        domain: "d0.example",
        pageRank: 5.25,
        rank: 12345,
      });
    }
  });

  it("fails gracefully on HTTP errors without leaking the key", async () => {
    const { fetchFn } = fakeFetch(() => ({ status: 401, body: {} }));
    const result = await getOpenPageRank(["example.com"], {
      env: { OPEN_PAGERANK_API_KEY: "secret-key" },
      fetchFn,
    });
    expect(result).toMatchObject({ configured: true, ok: false });
    if (result.configured && !result.ok) {
      expect(result.error).toContain("401");
      expect(result.error).not.toContain("secret-key");
    }
  });
});

const BING_BACKLINKS = `URL,Anchor Text,Discovered
https://blog.example/post,"best seo, ever",2026-12-01
https://news.example/story,Revenue Boomers,2026-12-02
,missing url,2026-12-03`;

const BING_KEYWORDS = `Query,Clicks,Impressions,CTR,Avg Position
seo agency las vegas,42,"1,200",3.5%,4.2
seo services,10,300,3.3%,7`;

const AHREFS_BACKLINKS =
  "Referring page URL\tDomain rating\tAnchor\tTarget URL\n" +
  "https://blog.example/post\t61\tseo agency\thttps://revenueboomers.com/\n";

const AHREFS_KEYWORDS = `Keyword,Volume,Position,URL
seo agency,8100,5,https://revenueboomers.com/seo-agency/`;

describe("CSV import parsers", () => {
  it("parses Bing backlink exports, skipping bad rows", () => {
    const result = parseBingWmtCsv(BING_BACKLINKS);
    expect(result.kind).toBe("backlinks");
    expect(result.backlinks).toHaveLength(2);
    expect(result.backlinks[0]).toMatchObject({
      sourceUrl: "https://blog.example/post",
      sourceDomain: "blog.example",
      anchor: "best seo, ever",
    });
    expect(result.skippedRows).toBe(1);
  });

  it("parses Bing keyword exports with formatted numbers", () => {
    const result = parseBingWmtCsv(BING_KEYWORDS);
    expect(result.kind).toBe("keywords");
    expect(result.keywords[0]).toEqual({
      keyword: "seo agency las vegas",
      clicks: 42,
      impressions: 1200,
      ctr: 3.5,
      position: 4.2,
      volume: null,
      url: null,
    });
  });

  it("parses Ahrefs TSV backlinks and CSV keywords", () => {
    const backlinks = parseAhrefsCsv(AHREFS_BACKLINKS);
    expect(backlinks.kind).toBe("backlinks");
    expect(backlinks.backlinks[0]).toMatchObject({
      sourceDomain: "blog.example",
      authority: 61,
      targetUrl: "https://revenueboomers.com/",
    });
    const keywords = parseAhrefsCsv(AHREFS_KEYWORDS);
    expect(keywords.keywords[0]).toMatchObject({
      keyword: "seo agency",
      volume: 8100,
      position: 5,
    });
  });

  it("returns unknown for unrecognized files", () => {
    expect(parseBingWmtCsv("foo,bar\n1,2").kind).toBe("unknown");
  });

  it("Bing hook always points at manual import", () => {
    expect(bingWmtHook({}).configured).toBe(false);
    const withKey = bingWmtHook({ BING_WMT_API_KEY: "k" });
    expect(withKey.configured).toBe(true);
    expect(withKey.mode).toBe("manual-import");
  });
});

describe("getKeywordVolumes", () => {
  it("returns not-configured without a key", async () => {
    const { fetchFn, calls } = fakeFetch(() => ({ body: {} }));
    const result = await getKeywordVolumes(["seo agency"], {
      env: {},
      fetchFn,
    });
    expect(result.configured).toBe(false);
    expect(calls).toEqual([]);
  });

  it("parses volume/CPC/competition and fails gracefully on bad shapes", async () => {
    const good = fakeFetch(() => ({
      body: {
        data: [
          {
            keyword: "seo agency",
            vol: 8100,
            cpc: { value: "12.50" },
            competition: 0.8,
          },
        ],
      },
    }));
    const result = await getKeywordVolumes(["seo agency"], {
      env: { KEYWORDS_EVERYWHERE_API_KEY: "k" },
      fetchFn: good.fetchFn,
    });
    expect(result).toMatchObject({ configured: true, ok: true });
    if (result.configured && result.ok) {
      expect(result.data[0]).toEqual({
        keyword: "seo agency",
        volume: 8100,
        cpcUsd: 12.5,
        competition: 0.8,
      });
    }

    const bad = fakeFetch(() => ({ body: { unexpected: true } }));
    const failed = await getKeywordVolumes(["seo agency"], {
      env: { KEYWORDS_EVERYWHERE_API_KEY: "k" },
      fetchFn: bad.fetchFn,
    });
    expect(failed).toMatchObject({ configured: true, ok: false });
  });
});

describe("linkIntersect", () => {
  it("ranks gap targets by competitor count, excluding domains linking to us", () => {
    const targets = linkIntersect({
      ownReferringDomains: ["https://www.ours.example/page", "shared.example"],
      competitors: [
        {
          domain: "rival-a.example",
          referringDomains: ["shared.example", "gap.example", "only-a.example"],
        },
        {
          domain: "rival-b.example",
          referringDomains: ["https://gap.example/post", "ours.example"],
        },
      ],
    });
    expect(targets).toEqual([
      {
        domain: "gap.example",
        competitorCount: 2,
        competitors: ["rival-a.example", "rival-b.example"],
      },
      {
        domain: "only-a.example",
        competitorCount: 1,
        competitors: ["rival-a.example"],
      },
    ]);
  });
});
