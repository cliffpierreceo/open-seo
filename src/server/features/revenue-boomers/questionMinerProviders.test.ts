import { describe, expect, it, vi } from "vitest";
import {
  buildDataForSeoRequest,
  buildSerperRequest,
  estimateMiningCost,
  mineWithDataForSeo,
  mineWithSerper,
  parseDataForSeoResponse,
  parseSerperResponse,
} from "./questionMinerProviders";

// Shape mirrors get-serp-results.ts / its test: a people_also_ask item whose
// nested items carry title + expanded_element answers.
const dataForSeoFixture = {
  status_code: 20000,
  tasks: [
    {
      status_code: 20000,
      data: { keyword: "seo services" },
      result: [
        {
          items: [
            { type: "organic", url: "https://a.com/seo", title: "SEO" },
            {
              type: "people_also_ask",
              items: [
                {
                  title: "How much does SEO cost?",
                  expanded_element: [
                    {
                      type: "people_also_ask_expanded_element",
                      url: "https://a.com/cost",
                      domain: "a.com",
                      description: "Most businesses pay $1,500+/month.",
                    },
                    {
                      type: "people_also_ask",
                      items: [
                        {
                          title: "Is SEO worth it for a small business?",
                          expanded_element: [
                            {
                              type: "people_also_ask_ai_overview_expanded_element",
                              items: null,
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
                { title: "How long does SEO take?", expanded_element: null },
              ],
            },
            {
              type: "related_searches",
              items: [{ title: "seo services near me" }],
            },
          ],
        },
      ],
    },
  ],
};

const serperFixture = {
  peopleAlsoAsk: [
    {
      question: "How much does SEO cost?",
      snippet: "Most businesses pay $1,500+/month.",
      title: "SEO Cost Guide",
      link: "https://a.com/cost",
    },
  ],
  relatedSearches: [{ query: "seo services near me" }],
  organic: [{ link: "https://a.com/seo" }],
};

describe("request builders", () => {
  it("builds a DataForSEO standard-queue request with PAA click depth", () => {
    const request = buildDataForSeoRequest(["seo services"], {
      peopleAlsoAskClickDepth: 3,
    });
    expect(request.url).toContain("/serp/google/organic/task_post");
    expect(request.body).toEqual([
      expect.objectContaining({
        keyword: "seo services",
        location_code: 2840,
        people_also_ask_click_depth: 3,
      }),
    ]);
    // Auth is attached at send time, never baked into the built request.
    expect(JSON.stringify(request)).not.toContain("Authorization");
  });

  it("clamps click depth to 4 and uses the live endpoint when asked", () => {
    const request = buildDataForSeoRequest(["seo"], {
      queue: "live",
      peopleAlsoAskClickDepth: 9,
    });
    expect(request.url).toContain("/live/advanced");
    expect(request.body).toEqual([
      expect.objectContaining({ people_also_ask_click_depth: 4 }),
    ]);
  });

  it("builds a Serper request without the API key in it", () => {
    const request = buildSerperRequest("seo services");
    expect(request.url).toBe("https://google.serper.dev/search");
    expect(request.body).toEqual(
      expect.objectContaining({ q: "seo services" }),
    );
    expect(JSON.stringify(request)).not.toContain("X-API-KEY");
  });
});

describe("parsers", () => {
  it("extracts PAA (including click-depth nesting), related, and organic URLs", () => {
    const { questions, organicUrlsBySeed } =
      parseDataForSeoResponse(dataForSeoFixture);
    expect(questions.map((question) => question.question)).toEqual([
      "How much does SEO cost?",
      "Is SEO worth it for a small business?",
      "How long does SEO take?",
      "seo services near me",
    ]);
    expect(questions[0]).toMatchObject({
      source: "paa",
      seed: "seo services",
      answerSnippet: "Most businesses pay $1,500+/month.",
      url: "https://a.com/cost",
    });
    expect(questions[3].source).toBe("related");
    expect(organicUrlsBySeed["seo services"]).toEqual(["https://a.com/seo"]);
  });

  it("extracts Serper peopleAlsoAsk and relatedSearches", () => {
    const { questions, organicUrls } = parseSerperResponse(
      serperFixture,
      "seo services",
    );
    expect(questions).toHaveLength(2);
    expect(questions[0]).toMatchObject({
      source: "paa",
      answerSnippet: "Most businesses pay $1,500+/month.",
      url: "https://a.com/cost",
    });
    expect(questions[1]).toMatchObject({
      source: "related",
      question: "seo services near me",
    });
    expect(organicUrls).toEqual(["https://a.com/seo"]);
  });

  it("returns empty results for malformed payloads instead of throwing", () => {
    expect(parseDataForSeoResponse({ tasks: "nope" }).questions).toEqual([]);
    expect(parseSerperResponse(null, "seo").questions).toEqual([]);
  });
});

describe("missing-key state", () => {
  it("reports not-configured without calling fetch", async () => {
    const fetchFn = vi.fn();
    await expect(
      mineWithDataForSeo({ fetchFn }, ["seo"]),
    ).resolves.toMatchObject({
      configured: false,
      provider: "dataforseo",
    });
    await expect(mineWithSerper({ fetchFn }, ["seo"])).resolves.toMatchObject({
      configured: false,
      provider: "serper",
    });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("mines via injected fetch when configured", async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => serperFixture,
    }));
    const result = await mineWithSerper({ serperApiKey: "test-key", fetchFn }, [
      "seo services",
    ]);
    expect(result.configured).toBe(true);
    if (result.configured) expect(result.questions).toHaveLength(2);
    expect(fetchFn).toHaveBeenCalledWith(
      "https://google.serper.dev/search",
      expect.objectContaining({
        headers: expect.objectContaining({ "X-API-KEY": "test-key" }),
      }),
    );
  });
});

describe("estimateMiningCost", () => {
  it("prices standard queue + click surcharge per seed", () => {
    const estimate = estimateMiningCost({
      seedCount: 100,
      queue: "standard",
      peopleAlsoAskClickDepth: 2,
    });
    // 100 x ($0.0006 + 2 x $0.00015) = $0.09
    expect(estimate.perSeedUsd).toBeCloseTo(0.0009, 10);
    expect(estimate.totalUsd).toBeCloseTo(0.09, 10);
  });

  it("prices live queue and clamps click depth", () => {
    const estimate = estimateMiningCost({
      seedCount: 10,
      queue: "live",
      peopleAlsoAskClickDepth: 99,
    });
    expect(estimate.peopleAlsoAskClickDepth).toBe(4);
    expect(estimate.totalUsd).toBeCloseTo(10 * (0.002 + 4 * 0.00015), 10);
  });
});
