import { describe, expect, it } from "vitest";
import {
  analyzeSerpGap,
  extractPageProfile,
  type PageProfile,
} from "@/shared/revenue-boomers/serp-gap";

const KEYWORD = "seo services";

function profile(url: string, markdown: string): PageProfile {
  return extractPageProfile({ url, markdown }, KEYWORD);
}

describe("extractPageProfile", () => {
  it("extracts headings, word count, links, media, FAQ, schema and coverage", () => {
    const page = extractPageProfile(
      {
        url: "https://example.com/seo-services",
        title: "SEO Services for Roofers",
        markdown: [
          "# SEO Services for Roofers",
          "",
          "Intro seo services help roofers get calls.",
          "",
          "## Pricing Guide",
          "",
          "Pricing depends on competition and content.",
          "",
          "![team photo](https://example.com/team.jpg)",
          '<img src="https://example.com/chart.png" alt="chart">',
          "",
          "See [our audit](https://example.com/audit) and [Google](https://www.google.com/) plus [local](/pricing).",
          "",
          "```",
          "## Not A Heading",
          "ignored words inside the fence",
          "```",
          "",
          "## Frequently Asked Questions",
          "",
          "### How much does SEO cost?",
          "### What is included?",
          "### Can you guarantee rankings?",
          "",
          "<!-- application/ld+json schema.org -->",
        ].join("\n"),
      },
      KEYWORD,
    );

    expect(page.title).toBe("SEO Services for Roofers");
    expect(page.h1).toEqual(["SEO Services for Roofers"]);
    expect(page.h2).toEqual(["Pricing Guide", "Frequently Asked Questions"]);
    expect(page.h3).toEqual([
      "How much does SEO cost?",
      "What is included?",
      "Can you guarantee rankings?",
    ]);
    // Heading + body words; image, <img>, comment and fenced code excluded.
    expect(page.wordCount).toBe(41);
    expect(page.internalLinks).toBe(2);
    expect(page.externalLinks).toBe(1);
    expect(page.mediaCount).toBe(2);
    expect(page.questions).toEqual(page.h3);
    expect(page.hasFaq).toBe(true);
    expect(page.hasSchema).toBe(true);
    expect(page.keywordCoverage).toEqual({
      keyword: KEYWORD,
      inTitle: true,
      inH1: true,
      mentions: 2,
    });
    // Heading tokens weigh x3 ("pricing" = heading 3 + body 1), heading
    // bigrams are topics, and keyword tokens never are.
    expect(page.topics).toContainEqual({ term: "pricing", count: 4 });
    expect(page.topics).toContainEqual({ term: "pricing guide", count: 3 });
    expect(page.topics.map((topic) => topic.term)).not.toContain("seo");
    expect(page.topics.map((topic) => topic.term)).not.toContain("services");
  });

  it("prefers snapshot.links and classifies internal vs external", () => {
    const page = extractPageProfile(
      {
        url: "https://example.com/page",
        markdown: "# Page\n\n[ignored](https://ignored.example/)",
        links: [
          "https://www.example.com/a",
          "/relative",
          "//example.com/protocol-relative",
          "https://other.com/b",
          "mailto:hello@example.com",
          "#fragment",
        ],
      },
      KEYWORD,
    );
    expect(page.internalLinks).toBe(3);
    expect(page.externalLinks).toBe(1);
    expect(page.title).toBeNull();
    expect(page.hasFaq).toBe(false);
    expect(page.hasSchema).toBe(false);
  });
});

// Four competitors: all share Pricing Guide + Local SEO Checklist and the
// "citations" topic; three share Case Studies; only one has Timeline.
function competitors(): PageProfile[] {
  const shared = [
    "## Pricing Guide",
    "",
    "Pricing and reviews matter. Citations citations citations.",
    "",
    "## Local SEO Checklist",
    "",
    "Checklist details for local visibility.",
  ];
  return [1, 2, 3, 4].map((n) =>
    profile(
      `https://competitor${n}.com/seo-services`,
      [
        "# SEO Services",
        "",
        ...shared,
        ...(n <= 3 ? ["", "## Case Studies", "", "Results and reviews."] : []),
        ...(n === 1 ? ["", "## Timeline", "", "Weeks and milestones."] : []),
      ].join("\n"),
    ),
  );
}

function ourPage(): PageProfile {
  return profile(
    "https://example.com/seo-services",
    [
      "# SEO Services",
      "",
      "## Pricing Guide",
      "",
      "Pricing and reviews for roofers.",
    ].join("\n"),
  );
}

describe("analyzeSerpGap", () => {
  it("finds consensus topics/headings and what we are missing", () => {
    const analysis = analyzeSerpGap({
      keyword: KEYWORD,
      ourPage: ourPage(),
      competitors: competitors(),
    });

    expect(analysis.competitorCount).toBe(4);
    // Default threshold is ceil(4/2) = 2, so Timeline (1 page) is out.
    expect(analysis.missingHeadings).toEqual([
      { heading: "Local SEO Checklist", pages: 4, total: 4 },
      { heading: "Case Studies", pages: 3, total: 3 },
    ]);
    const citations = analysis.consensusTopics.find(
      (topic) => topic.term === "citations",
    );
    expect(citations?.pages).toBe(4);
    expect(analysis.missingTopics.map((topic) => topic.term)).toContain(
      "citations",
    );
    // Covered by our page, so consensus but not missing.
    expect(analysis.missingTopics.map((topic) => topic.term)).not.toContain(
      "reviews",
    );
    expect(analysis.missingTopics.map((topic) => topic.term)).not.toContain(
      "pricing",
    );
  });

  it("clamps the consensus threshold to 1..competitorCount", () => {
    const strict = analyzeSerpGap({
      keyword: KEYWORD,
      ourPage: ourPage(),
      competitors: competitors(),
      consensusThreshold: 99,
    });
    // Clamped to 4: only headings on every competitor page remain.
    expect(strict.missingHeadings).toEqual([
      { heading: "Local SEO Checklist", pages: 4, total: 4 },
    ]);

    const loose = analyzeSerpGap({
      keyword: KEYWORD,
      ourPage: ourPage(),
      competitors: competitors(),
      consensusThreshold: 0,
    });
    // Clamped to 1: the single-competitor Timeline heading now counts.
    expect(loose.missingHeadings.map((row) => row.heading)).toContain(
      "Timeline",
    );
  });

  it("dedupes competitor questions, ranks by pages asking, drops ours", () => {
    const withQuestions = (url: string, questions: string[]) =>
      profile(
        url,
        ["# SEO Services", "", ...questions.map((q) => `### ${q}`)].join("\n"),
      );
    const analysis = analyzeSerpGap({
      keyword: KEYWORD,
      ourPage: withQuestions("https://example.com/seo-services", [
        "What is included?",
      ]),
      competitors: [
        withQuestions("https://a.com/x", [
          "How much does it cost?",
          "What is included?",
          "When will results show?",
        ]),
        withQuestions("https://b.com/x", [
          "how much does it cost",
          "What is included?",
        ]),
        withQuestions("https://c.com/x", ["How much does it cost?!"]),
      ],
    });
    expect(analysis.questionsToAnswer).toEqual([
      "How much does it cost?",
      "When will results show?",
    ]);
  });

  it("computes word-count median, top quartile and target range", () => {
    const words = (url: string, count: number) =>
      profile(url, "alpha ".repeat(count));
    const rivals = [100, 200, 300, 400].map((count, index) =>
      words(`https://c${index}.com/x`, count),
    );

    const below = analyzeSerpGap({
      keyword: KEYWORD,
      ourPage: words("https://example.com/x", 150),
      competitors: rivals,
    });
    expect(below.wordCount).toEqual({
      ours: 150,
      median: 250,
      topQuartile: 325,
      targetRange: [250, 325],
    });

    // Already past the median: the range never asks us to shrink.
    const between = analyzeSerpGap({
      keyword: KEYWORD,
      ourPage: words("https://example.com/x", 280),
      competitors: rivals,
    });
    expect(between.wordCount.targetRange).toEqual([280, 325]);

    const above = analyzeSerpGap({
      keyword: KEYWORD,
      ourPage: words("https://example.com/x", 500),
      competitors: rivals,
    });
    expect(above.wordCount.targetRange).toEqual([500, 500]);
  });

  it("reports advantages where we beat the median or the minority", () => {
    const ours = extractPageProfile(
      {
        url: "https://example.com/seo-services",
        markdown: [
          "# SEO Services",
          "",
          "## Podcasting Playbook",
          "",
          "Podcasting podcasting podcasting for roofers. ".repeat(10),
          "![a](https://example.com/a.jpg) ![b](https://example.com/b.jpg) ![c](https://example.com/c.jpg)",
          "",
          "## Frequently Asked Questions",
          "",
          "<!-- schema.org -->",
        ].join("\n"),
        links: ["/a", "/b", "/c", "/d", "/e"],
      },
      KEYWORD,
    );
    const rivals = [1, 2, 3, 4].map((n) =>
      extractPageProfile(
        {
          url: `https://competitor${n}.com/x`,
          markdown: [
            "# SEO Services",
            "",
            "Short competitor page about pricing.",
            ...(n === 1 ? ["", "<!-- schema.org -->"] : []),
          ].join("\n"),
          links: ["/only"],
        },
        KEYWORD,
      ),
    );

    const analysis = analyzeSerpGap({
      keyword: KEYWORD,
      ourPage: ours,
      competitors: rivals,
    });
    const text = analysis.advantages.join("\n");
    expect(text).toContain("Word count");
    expect(text).toContain("beats the competitor median");
    expect(text).toContain("Internal links 5 beat the competitor median of 1");
    expect(text).toContain("Media count 3 beats the competitor median of 0");
    expect(text).toContain("only 1 of 4 competitor pages");
    expect(text).toContain("FAQ coverage on our page but only 0 of 4");
    expect(text).toContain("podcasting");
    expect(analysis.schemaGap).toEqual({
      competitorsWithSchema: 1,
      total: 4,
      oursHasSchema: true,
    });
    expect(analysis.faqGap).toEqual({
      competitorsWithFaq: 0,
      total: 4,
      oursHasFaq: true,
    });
  });

  it("renders a brief with the gaps and the no-promise line", () => {
    const analysis = analyzeSerpGap({
      keyword: KEYWORD,
      ourPage: ourPage(),
      competitors: competitors(),
    });
    const brief = analysis.briefMarkdown;
    expect(brief).toContain("# SERP gap brief: seo services");
    expect(brief).toContain("## Sections to add");
    expect(brief).toContain(
      "- Local SEO Checklist (on 4 of 4 competitor pages)",
    );
    expect(brief).toContain("## Topics to cover");
    expect(brief).toContain("citations");
    expect(brief).toContain("## Questions to answer");
    expect(brief).toContain("## Target word count");
    expect(brief).toContain("not a ranking promise");
    expect(brief).toContain("## Schema, FAQ, links and media");
    expect(brief).toContain("## Where we already win");
  });

  it("handles zero competitors without inventing a consensus", () => {
    const ours = ourPage();
    const analysis = analyzeSerpGap({
      keyword: KEYWORD,
      ourPage: ours,
      competitors: [],
    });
    expect(analysis.competitorCount).toBe(0);
    expect(analysis.consensusTopics).toEqual([]);
    expect(analysis.missingTopics).toEqual([]);
    expect(analysis.missingHeadings).toEqual([]);
    expect(analysis.questionsToAnswer).toEqual([]);
    expect(analysis.advantages).toEqual([]);
    expect(analysis.wordCount.targetRange).toEqual([
      ours.wordCount,
      ours.wordCount,
    ]);
    expect(analysis.briefMarkdown).toContain("not a ranking promise");
  });
});
