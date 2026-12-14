import { describe, expect, it } from "vitest";
import type { FetchLike } from "./freeDataProviders";
import { estimateSerpGapCost, runSerpGapOptimizer } from "./serpGapService";

const KEYWORD = "seo services for dentists";
const OUR_URL = "https://revenueboomers.com/seo-for-dentists/";
const COMPETITORS = [
  "https://competitor-one.com/dental-seo/",
  "https://competitor-two.com/seo-for-dentists/",
  "https://competitor-three.com/dentist-seo-services/",
];

function pageMarkdown(title: string, headings: string[]): string {
  return [
    `# ${title}`,
    "",
    `${title} helps dental practices rank on Google and book more patients.`,
    ...headings.flatMap((heading) => [
      "",
      `## ${heading}`,
      "",
      `Detailed guidance on ${heading.toLowerCase()} for dentists, with examples, timelines, and pricing factors.`,
    ]),
  ].join("\n");
}

const PAGES: Record<string, string> = {
  [OUR_URL]: pageMarkdown("SEO Services for Dentists", ["What we do"]),
  [COMPETITORS[0]]: pageMarkdown("Dental SEO Services", [
    "How much does dental SEO cost?",
    "How long does SEO take for dentists?",
    "Local SEO for dental practices",
    "Dental SEO case studies",
  ]),
  [COMPETITORS[1]]: pageMarkdown("SEO for Dentists", [
    "How much does dental SEO cost?",
    "Local SEO for dental practices",
    "Google reviews for dentists",
    "Dental website design",
  ]),
  [COMPETITORS[2]]: pageMarkdown("Dentist SEO Services", [
    "How much does dental SEO cost?",
    "How long does SEO take for dentists?",
    "Local SEO for dental practices",
    "Frequently asked questions",
  ]),
};

function fakeFetch(organic: string[]): { fetchFn: FetchLike; calls: string[] } {
  const calls: string[] = [];
  const fetchFn: FetchLike = async (url, init) => {
    calls.push(url);
    let body: unknown = {};
    if (url.includes("google.serper.dev")) {
      body = { organic: organic.map((link) => ({ link })) };
    } else if (url.includes("api.firecrawl.dev")) {
      const parsed: unknown = JSON.parse(init?.body ?? "{}");
      const target =
        parsed !== null &&
        typeof parsed === "object" &&
        "url" in parsed &&
        typeof parsed.url === "string"
          ? parsed.url
          : undefined;
      const markdown = target ? PAGES[target] : undefined;
      body = markdown
        ? {
            success: true,
            data: {
              markdown,
              links: ["https://example.com/about"],
              metadata: { title: "Page title", sourceURL: target },
            },
          }
        : { success: false };
      if (!markdown) {
        return {
          ok: false,
          status: 500,
          json: async () => body,
          text: async () => JSON.stringify(body),
        };
      }
    } else if (url.includes("/chat/completions")) {
      body = {
        model: "free",
        choices: [
          { message: { content: "1. Add a dental SEO pricing section." } },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  };
  return { fetchFn, calls };
}

describe("serp gap optimizer service", () => {
  it("caps the cost estimate at 10 competitors + our page", () => {
    const capped = estimateSerpGapCost({ maxPages: 50 });
    expect(capped.serpProvider).toBe("dataforseo");
    expect(capped.serpUsd).toBeCloseTo(0.002);
    expect(capped.firecrawlCredits).toBe(11);

    const serper = estimateSerpGapCost({ maxPages: 3, provider: "serper" });
    expect(serper.serpUsd).toBe(0);
    expect(serper.firecrawlCredits).toBe(4);
    expect(serper.note).toContain("1 Serper credit");
  });

  it("returns not-configured with no SERP keys and never fetches", async () => {
    const { fetchFn, calls } = fakeFetch(COMPETITORS);
    const result = await runSerpGapOptimizer(
      { keyword: KEYWORD, ourUrl: OUR_URL },
      { env: {}, fetchFn },
    );
    expect(result.configured).toBe(false);
    if (!result.configured) {
      expect(result.reason).toContain("DATAFORSEO_API_KEY");
      expect(result.serpUrls).toEqual([]);
      expect(result.estimate.firecrawlCredits).toBe(11);
    }
    expect(calls).toEqual([]);
  });

  it("returns SERP URLs and the credit estimate when Firecrawl is missing", async () => {
    const { fetchFn } = fakeFetch(COMPETITORS);
    const result = await runSerpGapOptimizer(
      { keyword: KEYWORD, ourUrl: OUR_URL, maxPages: 3 },
      { env: { SERPER_API_KEY: "test-serper-key" }, fetchFn },
    );
    expect(result.configured).toBe(false);
    if (!result.configured) {
      expect(result.reason).toContain("FIRECRAWL_API_KEY");
      expect(result.serpUrls).toEqual(COMPETITORS);
      expect(result.estimate.serpProvider).toBe("serper");
      expect(result.estimate.firecrawlCredits).toBe(4);
    }
  });

  it("excludes our own domain from the competitor list", async () => {
    const { fetchFn } = fakeFetch([
      "https://revenueboomers.com/other-page/",
      "https://www.revenueboomers.com/another-page/",
      COMPETITORS[0],
      COMPETITORS[1],
    ]);
    const result = await runSerpGapOptimizer(
      { keyword: KEYWORD, ourUrl: OUR_URL },
      { env: { SERPER_API_KEY: "test-serper-key" }, fetchFn },
    );
    expect(result.serpUrls).toEqual([COMPETITORS[0], COMPETITORS[1]]);
  });

  it("runs end to end with mocked Serper, Firecrawl, and FreeLLM", async () => {
    const { fetchFn } = fakeFetch(COMPETITORS);
    const result = await runSerpGapOptimizer(
      { keyword: KEYWORD, ourUrl: OUR_URL, maxPages: 3 },
      {
        env: {
          SERPER_API_KEY: "test-serper-key",
          FIRECRAWL_API_KEY: "test-firecrawl-key",
          FREELLM_API_KEY: "test-freellm-key",
        },
        fetchFn,
      },
    );
    expect(result.configured).toBe(true);
    if (result.configured) {
      expect(result.serpProvider).toBe("serper");
      expect(result.serpUrls).toEqual(COMPETITORS);
      expect(result.scrapedPages).toBe(4);
      expect(result.failedUrls).toEqual([]);
      expect(result.briefMarkdown.length).toBeGreaterThan(50);
      expect(result.analysis.briefMarkdown).toBe(result.briefMarkdown);
      expect(result.llmSynthesis).toContain("pricing section");
    }
  });
});
