import { describe, expect, it } from "vitest";
import {
  buildContentBrief,
  checkCannibalization,
  clusterQuestions,
  dedupeQuestions,
  generateAutocompleteQueries,
  generateCommunitySerpQueries,
  type MinedQuestion,
} from "./question-miner";

const q = (
  question: string,
  extra: Partial<MinedQuestion> = {},
): MinedQuestion => ({
  question,
  source: "paa",
  seed: "seo services",
  ...extra,
});

describe("expansion query generation", () => {
  it("expands a seed with question prefixes, modifiers, and a-z", () => {
    const queries = generateAutocompleteQueries("seo services");
    expect(queries).toContain("what seo services");
    expect(queries).toContain("how seo services");
    expect(queries).toContain("seo services vs");
    expect(queries).toContain("seo services for");
    expect(queries).toContain("seo services near");
    expect(queries).toContain("seo services a");
    expect(queries).toContain("seo services z");
    expect(new Set(queries).size).toBe(queries.length);
  });

  it("builds site: queries for Reddit and Quora", () => {
    const queries = generateCommunitySerpQueries("seo services");
    expect(queries).toContainEqual({
      query: "site:reddit.com seo services",
      source: "reddit",
    });
    expect(queries).toContainEqual({
      query: "site:quora.com how seo services",
      source: "quora",
    });
  });
});

describe("dedupeQuestions", () => {
  it("collapses case/punctuation variants and keeps the richest copy", () => {
    const deduped = dedupeQuestions([
      q("How much does SEO cost?"),
      q("how much does seo cost", {
        answerSnippet: "$1,500+/mo",
        url: "https://a.com",
      }),
      q("How long does SEO take?"),
    ]);
    expect(deduped).toHaveLength(2);
    expect(deduped[0].answerSnippet).toBe("$1,500+/mo");
  });
});

describe("clusterQuestions", () => {
  it("groups rewordings of one intent and separates distinct intents", () => {
    const clusters = clusterQuestions([
      q("How much does SEO cost for a small business?"),
      q("How much does SEO cost for small businesses?"),
      q("What is the cost of SEO for a small business?"),
      q("How long does SEO take to show results?"),
      q("How long does it take for SEO results to show?"),
    ]);
    expect(clusters).toHaveLength(2);
    const cost = clusters.find((cluster) =>
      cluster.pillar.question.includes("cost"),
    );
    const timing = clusters.find((cluster) =>
      cluster.pillar.question.includes("long"),
    );
    expect(cost?.subQuestions).toHaveLength(2);
    expect(timing?.subQuestions).toHaveLength(1);
  });

  it("clusters differently-worded questions whose SERPs rank the same pages", () => {
    const serpUrls = ["https://a.com/1", "https://b.com/2", "https://c.com/3"];
    const clusters = clusterQuestions([
      q("Is SEO worth it for dentists?", { serpUrls }),
      q("Should a dental practice invest in search marketing?", { serpUrls }),
      q("How do I fix a leaking faucet?"),
    ]);
    expect(clusters).toHaveLength(2);
    expect(clusters[0].subQuestions).toHaveLength(1);
  });
});

describe("checkCannibalization", () => {
  const clusters = clusterQuestions([
    q("How much does SEO cost for a small business?"),
    q("What is the cost of SEO for a small business?"),
  ]);

  it("flags an existing page that already targets the cluster", () => {
    const check = checkCannibalization(clusters[0], [
      {
        url: "https://revenueboomers.com/blog/how-much-does-seo-cost/",
        title: "How Much Does SEO Cost?",
      },
      {
        url: "https://revenueboomers.com/seo-for-plumbers/",
        title: "SEO for Plumbers",
      },
    ]);
    expect(check.status).toBe("already-targeted");
    expect(check.action).toBe("refresh");
    expect(check.matchedUrl).toContain("how-much-does-seo-cost");
  });

  it("flags a GSC query already landing on a URL", () => {
    const check = checkCannibalization(
      clusters[0],
      [],
      [
        {
          query: "how much does seo cost for small business",
          url: "https://revenueboomers.com/pricing/",
        },
      ],
    );
    expect(check.status).toBe("already-targeted");
    expect(check.matchedUrl).toContain("/pricing/");
  });

  it("reports new when nothing overlaps", () => {
    const check = checkCannibalization(clusters[0], [
      {
        url: "https://revenueboomers.com/seo-for-plumbers/",
        title: "SEO for Plumbers",
      },
    ]);
    expect(check.status).toBe("new");
    expect(check.action).toBe("create");
    expect(check.matchedUrl).toBeUndefined();
  });
});

describe("buildContentBrief", () => {
  it("contains H1, sub-questions, FAQ, schema, and traffic placeholders", () => {
    const [cluster] = clusterQuestions([
      q("How much does SEO cost for a small business?", {
        answerSnippet: "Most pay $1,500+/mo.",
      }),
      q("What is the cost of SEO for a small business?"),
      q("How much does SEO cost for small businesses?"),
    ]);
    const brief = buildContentBrief(cluster);
    expect(brief).toContain("**H1:**");
    expect(brief).toContain("**Primary keyword:** seo services");
    expect(brief).toContain(
      "### What is the cost of SEO for a small business?",
    );
    expect(brief).toContain("## FAQ");
    expect(brief).toContain("FAQPage");
    expect(brief).toContain("Search volume: TBD");
    expect(brief).toContain("## Internal links");
  });
});
