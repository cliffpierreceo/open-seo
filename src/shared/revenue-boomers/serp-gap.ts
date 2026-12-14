/* eslint-disable max-lines -- Revenue Boomers agency module: profile extraction + gap analysis + brief colocated to keep the fork surface isolated. */
import { sort } from "remeda";
// SERP Top-10 Content Gap Optimizer core logic (Revenue Boomers).
//
// Pure and deterministic: no fetch, no LLM, no API keys. Callers scrape the
// ranking pages however they like (Firecrawl, a crawler, pasted markdown)
// and hand snapshots in; this module profiles each page, finds what a
// consensus of competitors covers that our page does not, and renders an
// "above and beyond" re-optimization brief from those facts only. Nothing
// here promises rankings — the brief says so explicitly.

export interface PageSnapshot {
  url: string;
  title?: string | null;
  markdown: string;
  links?: string[];
}

export interface PageProfile {
  url: string;
  title: string | null;
  h1: string[];
  h2: string[];
  h3: string[];
  wordCount: number;
  /** Top 40 terms, sorted count desc then term asc. Keyword tokens excluded. */
  topics: { term: string; count: number }[];
  /** Headings ending in "?" or starting how/what/why/when/where/can/does/is. */
  questions: string[];
  /** FAQ heading present, or at least 3 question headings. */
  hasFaq: boolean;
  /**
   * ld+json / "@type" / schema.org seen in the markdown. A scrape can strip
   * structured data, so false means "not detected", not "definitely absent".
   */
  hasSchema: boolean;
  internalLinks: number;
  externalLinks: number;
  /** Markdown images plus <img> tags. */
  mediaCount: number;
  keywordCoverage: {
    keyword: string;
    inTitle: boolean;
    inH1: boolean;
    /** Occurrences of the keyword phrase in the markdown text (not title). */
    mentions: number;
  };
}

export interface SerpGapAnalysis {
  keyword: string;
  competitorCount: number;
  /** Topics on at least the consensus threshold of competitor pages. */
  consensusTopics: { term: string; pages: number; total: number }[];
  /** Consensus topics absent from our topics and headings. */
  missingTopics: { term: string; pages: number; total: number }[];
  /** Consensus H2/H3 headings absent from our headings. */
  missingHeadings: { heading: string; pages: number; total: number }[];
  questionsToAnswer: string[];
  advantages: string[];
  wordCount: {
    ours: number;
    median: number;
    topQuartile: number;
    targetRange: [number, number];
  };
  schemaGap: {
    competitorsWithSchema: number;
    total: number;
    oursHasSchema: boolean;
  };
  faqGap: { competitorsWithFaq: number; total: number; oursHasFaq: boolean };
  linkGap: {
    medianInternal: number;
    oursInternal: number;
    medianExternal: number;
    oursExternal: number;
  };
  mediaGap: { medianMedia: number; oursMedia: number };
  briefMarkdown: string;
}

// ---------------------------------------------------------------------------
// Text normalization and tokens
// ---------------------------------------------------------------------------

const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "your",
  "you",
  "our",
  "are",
  "this",
  "that",
  "from",
  "have",
  "has",
  "had",
  "will",
  "can",
  "could",
  "should",
  "would",
  "what",
  "when",
  "where",
  "which",
  "while",
  "who",
  "whom",
  "why",
  "how",
  "all",
  "any",
  "each",
  "every",
  "more",
  "most",
  "other",
  "some",
  "such",
  "than",
  "then",
  "them",
  "they",
  "these",
  "those",
  "into",
  "over",
  "under",
  "about",
  "after",
  "before",
  "between",
  "through",
  "during",
  "out",
  "off",
  "per",
  "via",
  "not",
  "but",
  "its",
  "it",
  "is",
  "in",
  "on",
  "of",
  "to",
  "a",
  "an",
  "as",
  "at",
  "be",
  "by",
  "do",
  "does",
  "did",
  "done",
  "get",
  "gets",
  "got",
  "make",
  "makes",
  "made",
  "use",
  "using",
  "used",
  "also",
  "just",
  "like",
  "one",
  "two",
  "way",
  "ways",
  "need",
  "needs",
  "want",
  "help",
  "helps",
  "see",
  "look",
  "know",
  "take",
  "come",
  "go",
  "going",
]);

/** Lowercase, strip punctuation, collapse whitespace. Keeps word order. */
function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Alpha tokens of a text, lowercase, length >= 3, stopwords/excluded out. */
function contentTokens(text: string, excluded: Set<string>): string[] {
  const tokens: string[] = [];
  for (const token of text.toLowerCase().match(/[a-z]+/g) ?? []) {
    if (token.length < 3) continue;
    if (STOPWORDS.has(token) || excluded.has(token)) continue;
    tokens.push(token);
  }
  return tokens;
}

function keywordTokenSet(keyword: string): Set<string> {
  return new Set(keyword.toLowerCase().match(/[a-z]+/g) ?? []);
}

/** Count non-overlapping phrase occurrences in normalized text. */
function countPhrase(normalizedText: string, normalizedPhrase: string): number {
  if (!normalizedPhrase) return 0;
  const haystack = ` ${normalizedText} `;
  const needle = ` ${normalizedPhrase} `;
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count++;
    index = haystack.indexOf(needle, index + 1);
  }
  return count;
}

// ---------------------------------------------------------------------------
// Markdown parsing
// ---------------------------------------------------------------------------

/** Inline markdown/HTML to plain text: links keep anchor text, images go. */
function stripInline(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/<[^>]+>/g, " ")
    .replace(/[*_~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

interface ParsedMarkdown {
  h1: string[];
  h2: string[];
  h3: string[];
  /** Plain text of non-heading lines (code fences removed). */
  bodyText: string;
  /** Headings plus body, for word count and keyword mentions. */
  plainText: string;
}

/**
 * ATX headings (#, ##, ###) only; fenced code blocks are dropped entirely,
 * so example markup inside a fence never counts as headings or words.
 * Deeper headings (####+) fold into the body text.
 */
function parseMarkdown(markdown: string): ParsedMarkdown {
  const h1: string[] = [];
  const h2: string[] = [];
  const h3: string[] = [];
  const bodyLines: string[] = [];
  let inFence = false;

  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const heading = /^\s{0,3}(#{1,3})(?=\s)\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      const text = stripInline(heading[2]);
      if (text) {
        if (heading[1].length === 1) h1.push(text);
        else if (heading[1].length === 2) h2.push(text);
        else h3.push(text);
      }
      continue;
    }

    const body = stripInline(
      line
        .replace(/^\s{0,3}#{4,6}\s+/, "")
        .replace(/^\s*>\s?/, "")
        .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "")
        .replace(/\|/g, " "),
    );
    // Drop horizontal rules and table separator rows (---, :---:).
    if (body && !/^[-: ]+$/.test(body)) bodyLines.push(body);
  }

  const bodyText = bodyLines.join("\n");
  return {
    h1,
    h2,
    h3,
    bodyText,
    plainText: [...h1, ...h2, ...h3, bodyText].join("\n"),
  };
}

/** Markdown with fenced code blocks removed (for link/media extraction). */
function withoutFences(markdown: string): string {
  const kept: string[] = [];
  let inFence = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) kept.push(line);
  }
  return kept.join("\n");
}

function extractMarkdownLinks(markdown: string): string[] {
  const links: string[] = [];
  const inline =
    /(!?)\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g;
  for (const match of markdown.matchAll(inline)) {
    if (match[1] !== "!") links.push(match[2]);
  }
  for (const match of markdown.matchAll(/<a\s[^>]*href=["']([^"']+)["']/gi)) {
    links.push(match[1]);
  }
  for (const match of markdown.matchAll(/<((?:https?:)?\/\/[^>\s]+)>/g)) {
    links.push(match[1]);
  }
  return links;
}

function hostnameOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/**
 * Internal = same hostname as the page (www. ignored) or a relative URL.
 * Pure fragments, mailto/tel/javascript/data links count as neither.
 */
function classifyLinks(
  links: string[],
  pageUrl: string,
): { internal: number; external: number } {
  const pageHost = hostnameOf(pageUrl);
  let internal = 0;
  let external = 0;
  for (const raw of links) {
    const link = raw.trim();
    if (!link || link.startsWith("#")) continue;
    if (/^(mailto|tel|sms|javascript|data|blob):/i.test(link)) continue;
    const host = hostnameOf(link.startsWith("//") ? `https:${link}` : link);
    if (host === null) internal++;
    else if (pageHost !== null && host === pageHost) internal++;
    else external++;
  }
  return { internal, external };
}

// ---------------------------------------------------------------------------
// Page profile
// ---------------------------------------------------------------------------

const QUESTION_START = /^(how|what|why|when|where|can|does|is)\b/i;

function isQuestionHeading(heading: string): boolean {
  return heading.trim().endsWith("?") || QUESTION_START.test(heading.trim());
}

/**
 * Profile one scraped page for a keyword. Topics weight heading tokens x3
 * over body tokens and add adjacent bigrams from headings only (adjacency
 * is in the filtered token sequence, so stopwords/keyword tokens do not
 * break a bigram). Keyword tokens never appear as topics — coverage is
 * tracked separately in keywordCoverage.
 */
export function extractPageProfile(
  snapshot: PageSnapshot,
  keyword: string,
): PageProfile {
  const cleanKeyword = keyword.trim().replace(/\s+/g, " ");
  const parsed = parseMarkdown(snapshot.markdown);
  const headings = [...parsed.h1, ...parsed.h2, ...parsed.h3];
  const excluded = keywordTokenSet(cleanKeyword);

  const topicCounts = new Map<string, number>();
  const addTopic = (term: string, weight: number) => {
    topicCounts.set(term, (topicCounts.get(term) ?? 0) + weight);
  };
  for (const heading of headings) {
    const tokens = contentTokens(heading, excluded);
    tokens.forEach((token, index) => {
      addTopic(token, 3);
      if (index + 1 < tokens.length) {
        addTopic(`${token} ${tokens[index + 1]}`, 3);
      }
    });
  }
  for (const token of contentTokens(parsed.bodyText, excluded)) {
    addTopic(token, 1);
  }
  const topics = sort(
    [...topicCounts.entries()].map(([term, count]) => ({ term, count })),
    (a, b) => b.count - a.count || compareText(a.term, b.term),
  ).slice(0, 40);

  const seenQuestions = new Set<string>();
  const questions: string[] = [];
  for (const heading of headings) {
    if (!isQuestionHeading(heading)) continue;
    const key = normalizeText(heading);
    if (key && !seenQuestions.has(key)) {
      seenQuestions.add(key);
      questions.push(heading);
    }
  }

  const hasFaqHeading = headings.some((heading) => {
    const normalized = normalizeText(heading);
    return (
      /\bfaqs?\b/.test(normalized) ||
      normalized.includes("frequently asked questions")
    );
  });

  const unfenced = withoutFences(snapshot.markdown);
  const links = snapshot.links ?? extractMarkdownLinks(unfenced);
  const { internal, external } = classifyLinks(links, snapshot.url);
  const mediaCount =
    (unfenced.match(/!\[[^\]]*\]\([^)]*\)/g) ?? []).length +
    (unfenced.match(/<img\b/gi) ?? []).length;

  const title = snapshot.title?.trim() ? snapshot.title.trim() : null;
  const normalizedKeyword = normalizeText(cleanKeyword);
  const normalizedPlain = normalizeText(parsed.plainText);

  return {
    url: snapshot.url,
    title,
    h1: parsed.h1,
    h2: parsed.h2,
    h3: parsed.h3,
    wordCount: parsed.plainText
      .split(/\s+/)
      .filter((word) => /[a-z0-9]/i.test(word)).length,
    topics,
    questions,
    hasFaq: hasFaqHeading || questions.length >= 3,
    hasSchema: /ld\+json|"@type"|schema\.org/i.test(snapshot.markdown),
    internalLinks: internal,
    externalLinks: external,
    mediaCount,
    keywordCoverage: {
      keyword: cleanKeyword,
      inTitle:
        title !== null &&
        countPhrase(normalizeText(title), normalizedKeyword) > 0,
      inH1: parsed.h1.some(
        (heading) => countPhrase(normalizeText(heading), normalizedKeyword) > 0,
      ),
      mentions: countPhrase(normalizedPlain, normalizedKeyword),
    },
  };
}

// ---------------------------------------------------------------------------
// Gap analysis
// ---------------------------------------------------------------------------

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = sort(values, (a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** 75th percentile, linear interpolation between closest ranks. */
function topQuartile(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = sort(values, (a, b) => a - b);
  const index = (sorted.length - 1) * 0.75;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower);
}

interface ConsensusEntry {
  /** Original display forms seen, with occurrence counts. */
  forms: Map<string, number>;
  pages: number;
  total: number;
}

/** Most frequent display form; ties break alphabetically (deterministic). */
function displayForm(entry: ConsensusEntry): string {
  return sort(
    [...entry.forms.entries()],
    (a, b) => b[1] - a[1] || compareText(a[0], b[0]),
  )[0][0];
}

/** Codepoint order, so sorts are identical in every runtime/locale. */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function byPagesThenTotal(
  a: { pages: number; total: number },
  b: { pages: number; total: number },
): number {
  return b.pages - a.pages || b.total - a.total;
}

/**
 * Compare our page against the ranking competitors. A topic or heading is
 * "consensus" when it appears on at least `consensusThreshold` competitor
 * pages (default ceil(total/2) — at least 5 of a top 10 — clamped to
 * 1..total). Heading consensus matches on normalized heading text
 * (lowercase, punctuation stripped), so it is exact-ish: "Pricing Guide"
 * and "Pricing guide!" match, "Our Pricing" and "Pricing Guide" do not.
 * `total` on consensus rows is summed occurrences across competitors;
 * `pages` is how many competitor pages carry the item at least once.
 */
export function analyzeSerpGap(input: {
  keyword: string;
  ourPage: PageProfile;
  competitors: PageProfile[];
  consensusThreshold?: number;
}): SerpGapAnalysis {
  const { ourPage, competitors } = input;
  const keyword = input.keyword.trim().replace(/\s+/g, " ");
  const total = competitors.length;
  const requested =
    input.consensusThreshold !== undefined &&
    Number.isFinite(input.consensusThreshold)
      ? Math.floor(input.consensusThreshold)
      : Math.ceil(total / 2);
  const threshold = Math.min(Math.max(requested, 1), Math.max(total, 1));

  // Consensus topics.
  const topicEntries = new Map<string, ConsensusEntry>();
  for (const competitor of competitors) {
    const perPage = new Map<string, number>();
    for (const topic of competitor.topics) {
      perPage.set(topic.term, (perPage.get(topic.term) ?? 0) + topic.count);
    }
    for (const [term, count] of perPage) {
      const entry = topicEntries.get(term) ?? {
        forms: new Map(),
        pages: 0,
        total: 0,
      };
      entry.forms.set(term, (entry.forms.get(term) ?? 0) + count);
      entry.pages++;
      entry.total += count;
      topicEntries.set(term, entry);
    }
  }
  const consensusTopics =
    total === 0
      ? []
      : sort(
          [...topicEntries.entries()]
            .filter(([, entry]) => entry.pages >= threshold)
            .map(([term, entry]) => ({
              term,
              pages: entry.pages,
              total: entry.total,
            })),
          (a, b) => byPagesThenTotal(a, b) || compareText(a.term, b.term),
        );

  const ourTerms = new Set(ourPage.topics.map((topic) => topic.term));
  const ourHeadingsText = ` ${normalizeText(
    [...ourPage.h1, ...ourPage.h2, ...ourPage.h3].join(" "),
  )} `;
  const missingTopics = consensusTopics.filter(
    (topic) =>
      !ourTerms.has(topic.term) && !ourHeadingsText.includes(` ${topic.term} `),
  );

  // Consensus H2/H3 headings (H1s are page titles, not sections to add).
  const headingEntries = new Map<string, ConsensusEntry>();
  for (const competitor of competitors) {
    const perPage = new Map<string, { form: string; count: number }>();
    for (const heading of [...competitor.h2, ...competitor.h3]) {
      const key = normalizeText(heading);
      if (!key) continue;
      const existing = perPage.get(key);
      if (existing) existing.count++;
      else perPage.set(key, { form: heading, count: 1 });
    }
    for (const [key, { form, count }] of perPage) {
      const entry = headingEntries.get(key) ?? {
        forms: new Map(),
        pages: 0,
        total: 0,
      };
      entry.forms.set(form, (entry.forms.get(form) ?? 0) + count);
      entry.pages++;
      entry.total += count;
      headingEntries.set(key, entry);
    }
  }
  const ourHeadingKeys = new Set(
    [...ourPage.h1, ...ourPage.h2, ...ourPage.h3].map(normalizeText),
  );
  const missingHeadings =
    total === 0
      ? []
      : sort(
          [...headingEntries.entries()]
            .filter(
              ([key, entry]) =>
                entry.pages >= threshold && !ourHeadingKeys.has(key),
            )
            .map(([, entry]) => ({
              heading: displayForm(entry),
              pages: entry.pages,
              total: entry.total,
            })),
          (a, b) => byPagesThenTotal(a, b) || compareText(a.heading, b.heading),
        );

  // Questions competitors answer that we do not, most-asked first.
  const questionEntries = new Map<string, ConsensusEntry>();
  for (const competitor of competitors) {
    const seenOnPage = new Set<string>();
    for (const question of competitor.questions) {
      const key = normalizeText(question);
      if (!key || seenOnPage.has(key)) continue;
      seenOnPage.add(key);
      const entry = questionEntries.get(key) ?? {
        forms: new Map(),
        pages: 0,
        total: 0,
      };
      entry.forms.set(question, (entry.forms.get(question) ?? 0) + 1);
      entry.pages++;
      entry.total++;
      questionEntries.set(key, entry);
    }
  }
  const ourQuestionKeys = new Set(ourPage.questions.map(normalizeText));
  const questionsToAnswer = sort(
    [...questionEntries.entries()].filter(([key]) => !ourQuestionKeys.has(key)),
    (a, b) => b[1].pages - a[1].pages || compareText(a[0], b[0]),
  )
    .slice(0, 15)
    .map(([, entry]) => displayForm(entry));

  // Word count, schema/FAQ, link and media gaps.
  const competitorWords = competitors.map((page) => page.wordCount);
  const medianWords = Math.round(median(competitorWords));
  const quartileWords = Math.round(topQuartile(competitorWords));
  const ours = ourPage.wordCount;
  const targetRange: [number, number] =
    ours > medianWords
      ? [ours, Math.max(ours, quartileWords)]
      : [medianWords, Math.max(medianWords, quartileWords)];

  const schemaGap = {
    competitorsWithSchema: competitors.filter((page) => page.hasSchema).length,
    total,
    oursHasSchema: ourPage.hasSchema,
  };
  const faqGap = {
    competitorsWithFaq: competitors.filter((page) => page.hasFaq).length,
    total,
    oursHasFaq: ourPage.hasFaq,
  };
  const linkGap = {
    medianInternal: median(competitors.map((page) => page.internalLinks)),
    oursInternal: ourPage.internalLinks,
    medianExternal: median(competitors.map((page) => page.externalLinks)),
    oursExternal: ourPage.externalLinks,
  };
  const mediaGap = {
    medianMedia: median(competitors.map((page) => page.mediaCount)),
    oursMedia: ourPage.mediaCount,
  };

  const advantages = buildAdvantages({
    ourPage,
    total,
    threshold,
    medianWords,
    schemaGap,
    faqGap,
    linkGap,
    mediaGap,
    topicPages: new Map(
      [...topicEntries.entries()].map(([term, entry]) => [term, entry.pages]),
    ),
  });

  const analysis: SerpGapAnalysis = {
    keyword,
    competitorCount: total,
    consensusTopics,
    missingTopics,
    missingHeadings,
    questionsToAnswer,
    advantages,
    wordCount: {
      ours,
      median: medianWords,
      topQuartile: quartileWords,
      targetRange,
    },
    schemaGap,
    faqGap,
    linkGap,
    mediaGap,
    briefMarkdown: "",
  };
  analysis.briefMarkdown = buildBrief(analysis, ourPage);
  return analysis;
}

function buildAdvantages(args: {
  ourPage: PageProfile;
  total: number;
  threshold: number;
  medianWords: number;
  schemaGap: SerpGapAnalysis["schemaGap"];
  faqGap: SerpGapAnalysis["faqGap"];
  linkGap: SerpGapAnalysis["linkGap"];
  mediaGap: SerpGapAnalysis["mediaGap"];
  topicPages: Map<string, number>;
}): string[] {
  const { ourPage, total, threshold } = args;
  if (total === 0) return [];
  const advantages: string[] = [];

  if (ourPage.wordCount > args.medianWords) {
    advantages.push(
      `Word count ${ourPage.wordCount} beats the competitor median of ${args.medianWords}.`,
    );
  }
  if (args.linkGap.oursInternal > args.linkGap.medianInternal) {
    advantages.push(
      `Internal links ${args.linkGap.oursInternal} beat the competitor median of ${args.linkGap.medianInternal}.`,
    );
  }
  if (args.mediaGap.oursMedia > args.mediaGap.medianMedia) {
    advantages.push(
      `Media count ${args.mediaGap.oursMedia} beats the competitor median of ${args.mediaGap.medianMedia}.`,
    );
  }
  if (
    args.schemaGap.oursHasSchema &&
    args.schemaGap.competitorsWithSchema * 2 < total
  ) {
    advantages.push(
      `Structured data detected on our page but only ${args.schemaGap.competitorsWithSchema} of ${total} competitor pages.`,
    );
  }
  if (args.faqGap.oursHasFaq && args.faqGap.competitorsWithFaq * 2 < total) {
    advantages.push(
      `FAQ coverage on our page but only ${args.faqGap.competitorsWithFaq} of ${total} competitor pages.`,
    );
  }

  const underCovered = sort(
    ourPage.topics.filter(
      (topic) => (args.topicPages.get(topic.term) ?? 0) < threshold,
    ),
    (a, b) => b.count - a.count || compareText(a.term, b.term),
  ).slice(0, 5);
  if (underCovered.length > 0) {
    advantages.push(
      `Topic coverage most competitors lack: ${underCovered
        .map((topic) => topic.term)
        .join(
          ", ",
        )} (each on fewer than ${threshold} of ${total} competitor pages).`,
    );
  }
  return advantages;
}

// ---------------------------------------------------------------------------
// Re-optimization brief
// ---------------------------------------------------------------------------

function yesNo(value: boolean): string {
  return value ? "yes" : "no";
}

function buildBrief(analysis: SerpGapAnalysis, ourPage: PageProfile): string {
  const {
    keyword,
    competitorCount: total,
    missingTopics,
    missingHeadings,
    questionsToAnswer,
    advantages,
    wordCount,
    schemaGap,
    faqGap,
    linkGap,
    mediaGap,
  } = analysis;
  const medianCell = (value: number) => (total === 0 ? "n/a" : `${value}`);
  const coverage = ourPage.keywordCoverage;

  const lines: string[] = [
    `# SERP gap brief: ${keyword}`,
    "",
    total === 0
      ? `No competitor pages were supplied, so this brief only records our page (${ourPage.url}). Add the ranking pages to get a real gap analysis.`
      : `Our page (${ourPage.url}) compared against ${total} ranking competitor page${total === 1 ? "" : "s"} for "${keyword}". The goal is to go above and beyond what the consensus covers, not to copy any single page.`,
    "",
    "## Snapshot",
    "",
    "| Metric | Ours | Competitor median |",
    "| --- | --- | --- |",
    `| Word count | ${wordCount.ours} | ${medianCell(wordCount.median)} |`,
    `| Internal links | ${linkGap.oursInternal} | ${medianCell(linkGap.medianInternal)} |`,
    `| External links | ${linkGap.oursExternal} | ${medianCell(linkGap.medianExternal)} |`,
    `| Images / media | ${mediaGap.oursMedia} | ${medianCell(mediaGap.medianMedia)} |`,
    "",
    `- Structured data detected: ours ${yesNo(schemaGap.oursHasSchema)}; ${schemaGap.competitorsWithSchema} of ${total} competitor pages.`,
    `- FAQ coverage: ours ${yesNo(faqGap.oursHasFaq)}; ${faqGap.competitorsWithFaq} of ${total} competitor pages.`,
    `- Keyword "${keyword}": in title ${yesNo(coverage.inTitle)}, in H1 ${yesNo(coverage.inH1)}, ${coverage.mentions} mention${coverage.mentions === 1 ? "" : "s"} in the page text.`,
    "",
    "## Sections to add",
    "",
  ];

  if (missingHeadings.length === 0) {
    lines.push(
      "- None. Our headings already cover every section a consensus of competitors has.",
    );
  } else {
    for (const missing of missingHeadings) {
      lines.push(
        `- ${missing.heading} (on ${missing.pages} of ${total} competitor pages)`,
      );
    }
  }

  lines.push("", "## Topics to cover", "");
  if (missingTopics.length === 0) {
    lines.push(
      "- None. Our page already covers every consensus competitor topic.",
    );
  } else {
    for (const topic of missingTopics) {
      lines.push(
        `- ${topic.term} (on ${topic.pages} of ${total} competitor pages, ${topic.total} mentions)`,
      );
    }
  }

  lines.push("", "## Questions to answer", "");
  if (questionsToAnswer.length === 0) {
    lines.push("- None. No competitor question is missing from our page.");
  } else {
    for (const question of questionsToAnswer) lines.push(`- ${question}`);
  }

  lines.push(
    "",
    "## Target word count",
    "",
    `- Aim for roughly ${wordCount.targetRange[0]}-${wordCount.targetRange[1]} words (competitor median ${wordCount.median}, top quartile ${wordCount.topQuartile}; ours is currently ${wordCount.ours}).`,
    "- This range is a guide, not a ranking promise. Cover the sections, topics and questions above properly and let the length follow the coverage.",
    "",
    "## Schema, FAQ, links and media",
    "",
  );

  if (!coverage.inTitle || !coverage.inH1) {
    const missing = [
      coverage.inTitle ? null : "title",
      coverage.inH1 ? null : "H1",
    ]
      .filter(Boolean)
      .join(" and ");
    lines.push(
      `- Add the keyword "${keyword}" to the ${missing} — it is missing there today.`,
    );
  }
  if (schemaGap.oursHasSchema) {
    lines.push(
      "- Structured data is already detected on our page; keep it valid and update it when sections or FAQs change.",
    );
  } else if (schemaGap.competitorsWithSchema > 0) {
    lines.push(
      `- Add structured data matching the page type (and FAQPage markup if an FAQ section is added): ${schemaGap.competitorsWithSchema} of ${total} competitor pages have it detected and ours does not.`,
    );
  } else if (total > 0) {
    lines.push(
      "- No structured data was detected on any competitor page; adding valid markup for the page type is a differentiator, not a catch-up item.",
    );
  }
  lines.push(
    "- Schema detection reads the scraped markdown, and a scrape can strip structured data — verify in the page source before acting on a 'missing' result.",
  );
  if (faqGap.oursHasFaq) {
    lines.push(
      "- FAQ coverage is already present; fold any unanswered questions above into it.",
    );
  } else if (faqGap.competitorsWithFaq > 0) {
    lines.push(
      `- Add an FAQ section answering the questions above: ${faqGap.competitorsWithFaq} of ${total} competitor pages have FAQ coverage and ours does not.`,
    );
  } else if (questionsToAnswer.length > 0) {
    lines.push(
      "- Consider an FAQ section for the questions above; no competitor page has FAQ coverage, so it would set the page apart.",
    );
  }
  if (total > 0 && linkGap.oursInternal < linkGap.medianInternal) {
    lines.push(
      `- Add at least ${Math.ceil(linkGap.medianInternal - linkGap.oursInternal)} relevant internal link(s) to reach the competitor median of ${linkGap.medianInternal} (ours: ${linkGap.oursInternal}). Link the new sections to related service and blog pages.`,
    );
  } else if (total > 0) {
    lines.push(
      `- Internal linking is at or above the competitor median (${linkGap.oursInternal} vs ${linkGap.medianInternal}); link any new sections into related pages to keep it that way.`,
    );
  }
  if (total > 0 && linkGap.oursExternal < linkGap.medianExternal) {
    lines.push(
      `- Cite authoritative external sources where claims need backing: competitors link out a median of ${linkGap.medianExternal} times, ours ${linkGap.oursExternal}.`,
    );
  }
  if (total > 0 && mediaGap.oursMedia < mediaGap.medianMedia) {
    lines.push(
      `- Add images, screenshots or diagrams to reach roughly the competitor median of ${mediaGap.medianMedia} media items (ours: ${mediaGap.oursMedia}), placed inside the new sections rather than bunched at the top.`,
    );
  } else if (total > 0) {
    lines.push(
      `- Media is at or above the competitor median (${mediaGap.oursMedia} vs ${mediaGap.medianMedia}); keep new sections illustrated at the same standard.`,
    );
  }

  lines.push("", "## Where we already win", "");
  if (advantages.length === 0) {
    lines.push(
      "- No clear advantages over the competitor median yet — the gaps above are the work.",
    );
  } else {
    for (const advantage of advantages) lines.push(`- ${advantage}`);
  }
  lines.push("");

  return lines.join("\n");
}
