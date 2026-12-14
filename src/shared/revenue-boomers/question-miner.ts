/* eslint-disable max-lines -- Revenue Boomers agency module: clustering + brief logic colocated to keep the fork surface isolated. */
import { sort } from "remeda";
// Question Miner core logic (Revenue Boomers).
//
// Pure and client-safe: no I/O, no secrets, no scraping. Providers that call
// external APIs live in src/server/features/revenue-boomers/ and feed mined
// questions into the functions here. The pipeline is:
//
//   seed -> expansion queries (autocomplete / Reddit / Quora SERP strings)
//        -> mined questions (from a provider, or pasted in)
//        -> dedupe -> cluster into one-article groups
//        -> anti-cannibalization check against existing pages + GSC
//        -> markdown content brief per cluster

export type QuestionSource =
  | "paa"
  | "autocomplete"
  | "related"
  | "reddit"
  | "quora";

export interface MinedQuestion {
  question: string;
  source: QuestionSource;
  /** The seed keyword this question was mined from. */
  seed: string;
  answerSnippet?: string;
  url?: string;
  /**
   * Organic result URLs from the SERP this question came from, when the
   * provider supplies them. Used only as an extra clustering signal: two
   * questions whose SERPs rank mostly the same pages want the same article.
   */
  serpUrls?: string[];
}

export interface QuestionCluster {
  /** Slug of the pillar question; stable enough to key a brief on. */
  id: string;
  /** The question the article targets (H1 / primary keyword source). */
  pillar: MinedQuestion;
  /** Remaining questions, closest to the pillar first — H2s / FAQ entries. */
  subQuestions: MinedQuestion[];
  seeds: string[];
  sources: QuestionSource[];
}

// ---------------------------------------------------------------------------
// Normalization and tokens
// ---------------------------------------------------------------------------

const STOPWORDS = new Set([
  "a",
  "an",
  "the",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "do",
  "does",
  "did",
  "can",
  "could",
  "should",
  "would",
  "will",
  "shall",
  "what",
  "why",
  "how",
  "when",
  "where",
  "which",
  "who",
  "whom",
  "whose",
  "i",
  "you",
  "he",
  "she",
  "it",
  "we",
  "they",
  "my",
  "your",
  "our",
  "their",
  "to",
  "of",
  "in",
  "on",
  "for",
  "with",
  "without",
  "near",
  "at",
  "by",
  "from",
  "and",
  "or",
  "but",
  "if",
  "than",
  "then",
  "so",
  "as",
  "into",
  "about",
  "over",
  "under",
  "per",
  "vs",
  "versus",
  "much",
  "many",
  "long",
  "get",
  "got",
  "make",
  "made",
]);

/** Lowercase, strip punctuation, collapse whitespace. Keeps word order. */
export function normalizeQuestion(text: string): string {
  return text
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Deliberately tiny stemmer: just enough that "businesses"/"business" and
// "costs"/"cost" tokenize alike. Not a Porter stemmer and doesn't try to be.
function stem(token: string): string {
  if (token.length > 4 && token.endsWith("ies"))
    return `${token.slice(0, -3)}y`;
  if (token.length > 4 && token.endsWith("ing")) return token.slice(0, -3);
  if (token.length > 3 && token.endsWith("es")) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith("s") && !token.endsWith("ss")) {
    return token.slice(0, -1);
  }
  return token;
}

/** Content tokens of a question/title/slug: normalized, stopwords out, stemmed. */
export function questionTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const raw of normalizeQuestion(text.replace(/[-_/]+/g, " ")).split(
    " ",
  )) {
    if (!raw || STOPWORDS.has(raw)) continue;
    tokens.add(stem(raw));
  }
  return tokens;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared++;
  return shared / (a.size + b.size - shared);
}

function cosine(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared++;
  return shared / Math.sqrt(a.size * b.size);
}

/**
 * 0..1 token similarity between two questions. Jaccard alone punishes a short
 * pillar question against a long variant; cosine alone over-credits sharing
 * one rare token. The average is the compromise that clusters rewordings
 * without merging distinct intents that share the seed term.
 */
export function questionSimilarity(a: string, b: string): number {
  const tokensA = questionTokens(a);
  const tokensB = questionTokens(b);
  return (jaccard(tokensA, tokensB) + cosine(tokensA, tokensB)) / 2;
}

/** Overlap coefficient of two URL lists: shared / size of the smaller list. */
function serpOverlap(a: string[] | undefined, b: string[] | undefined): number {
  if (!a?.length || !b?.length) return 0;
  const setB = new Set(b.map((url) => url.toLowerCase()));
  const shared = a.filter((url) => setB.has(url.toLowerCase())).length;
  return shared / Math.min(a.length, b.length);
}

// ---------------------------------------------------------------------------
// Expansion query generation (query strings only — fetching is a provider job)
// ---------------------------------------------------------------------------

const QUESTION_PREFIXES = [
  "what",
  "how",
  "why",
  "can",
  "should",
  "is",
  "do",
  "when",
  "where",
  "which",
] as const;

const TRAILING_MODIFIERS = [
  "for",
  "with",
  "without",
  "near",
  "vs",
  "versus",
  "cost",
  "price",
  "examples",
  "near me",
] as const;

export interface AutocompleteExpansionOptions {
  /** seed + a..z (26 queries). Default true. */
  alphabet?: boolean;
  /** "what <seed>", "how <seed>", ... Default true. */
  questionPrefixes?: boolean;
  /** "<seed> for", "<seed> vs", "<seed> near", ... Default true. */
  modifiers?: boolean;
}

/**
 * Google Autocomplete expansion queries for a seed. These are strings to hand
 * to an autocomplete provider; this module never fetches them itself.
 */
export function generateAutocompleteQueries(
  seed: string,
  options: AutocompleteExpansionOptions = {},
): string[] {
  const clean = seed.trim().toLowerCase().replace(/\s+/g, " ");
  if (!clean) return [];
  const queries: string[] = [clean];
  if (options.questionPrefixes !== false) {
    for (const prefix of QUESTION_PREFIXES) queries.push(`${prefix} ${clean}`);
  }
  if (options.modifiers !== false) {
    for (const modifier of TRAILING_MODIFIERS)
      queries.push(`${clean} ${modifier}`);
  }
  if (options.alphabet !== false) {
    for (let code = 97; code <= 122; code++) {
      queries.push(`${clean} ${String.fromCharCode(code)}`);
    }
  }
  return [...new Set(queries)];
}

export interface SerpExpansionQuery {
  query: string;
  source: Extract<QuestionSource, "reddit" | "quora">;
}

/**
 * site: SERP queries that surface real Reddit/Quora questions for a seed.
 * Query strings only — run them through a SERP provider, never scrape the
 * sites directly.
 */
export function generateCommunitySerpQueries(
  seed: string,
): SerpExpansionQuery[] {
  const clean = seed.trim().toLowerCase().replace(/\s+/g, " ");
  if (!clean) return [];
  const queries: SerpExpansionQuery[] = [];
  for (const [source, domain] of [
    ["reddit", "reddit.com"],
    ["quora", "quora.com"],
  ] as const) {
    queries.push({ query: `site:${domain} ${clean}`, source });
    for (const prefix of ["how", "why", "what", "should"]) {
      queries.push({ query: `site:${domain} ${prefix} ${clean}`, source });
    }
  }
  return queries;
}

// ---------------------------------------------------------------------------
// Dedupe
// ---------------------------------------------------------------------------

/**
 * Collapse questions that differ only in case/punctuation/wording stopwords
 * ("How much does SEO cost?" vs "how much does seo cost"). The richest copy
 * wins (answer snippet, then URL); first-appearance order is preserved.
 */
export function dedupeQuestions(questions: MinedQuestion[]): MinedQuestion[] {
  const byKey = new Map<string, MinedQuestion>();
  for (const question of questions) {
    const key = normalizeQuestion(question.question);
    if (!key) continue;
    const existing = byKey.get(key);
    if (!existing || richness(question) > richness(existing)) {
      byKey.set(key, question);
    }
  }
  return [...byKey.values()];
}

function richness(question: MinedQuestion): number {
  return (question.answerSnippet ? 2 : 0) + (question.url ? 1 : 0);
}

// ---------------------------------------------------------------------------
// Clustering
// ---------------------------------------------------------------------------

export interface ClusterOptions {
  /** Token similarity at/above which two questions share an article. Default 0.45. */
  similarityThreshold?: number;
  /**
   * SERP-overlap coefficient at/above which two questions share an article
   * even if wording differs. Default 0.34 (a third of the smaller SERP).
   */
  serpOverlapThreshold?: number;
}

/**
 * Group mined questions into one-article clusters (union-find over pairwise
 * similarity, so A~B and B~C chain into one cluster). The pillar is the
 * medoid — the question most similar to the rest of its cluster — preferring
 * one with an answer snippet, then the shortest wording.
 */
export function clusterQuestions(
  questions: MinedQuestion[],
  options: ClusterOptions = {},
): QuestionCluster[] {
  const similarityThreshold = options.similarityThreshold ?? 0.45;
  const serpOverlapThreshold = options.serpOverlapThreshold ?? 0.34;
  const deduped = dedupeQuestions(questions);

  const parent = deduped.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root];
    while (parent[index] !== root) {
      const next = parent[index];
      parent[index] = root;
      index = next;
    }
    return root;
  };

  const similarity: number[][] = deduped.map(() => deduped.map(() => 0));
  for (let i = 0; i < deduped.length; i++) {
    for (let j = i + 1; j < deduped.length; j++) {
      const score = questionSimilarity(
        deduped[i].question,
        deduped[j].question,
      );
      similarity[i][j] = score;
      similarity[j][i] = score;
      const overlap = serpOverlap(deduped[i].serpUrls, deduped[j].serpUrls);
      if (score >= similarityThreshold || overlap >= serpOverlapThreshold) {
        parent[find(i)] = find(j);
      }
    }
  }

  const groups = new Map<number, number[]>();
  deduped.forEach((_, index) => {
    const root = find(index);
    groups.set(root, [...(groups.get(root) ?? []), index]);
  });

  const clusters = [...groups.values()].map((members) => {
    const pillarIndex = members.reduce((best, index) => {
      const score = (candidate: number) =>
        members.reduce((sum, other) => sum + similarity[candidate][other], 0);
      if (score(index) !== score(best))
        return score(index) > score(best) ? index : best;
      if (richness(deduped[index]) !== richness(deduped[best])) {
        return richness(deduped[index]) > richness(deduped[best])
          ? index
          : best;
      }
      return deduped[index].question.length < deduped[best].question.length
        ? index
        : best;
    }, members[0]);

    const subQuestions = sort(
      members.filter((index) => index !== pillarIndex),
      (a, b) => similarity[pillarIndex][b] - similarity[pillarIndex][a],
    ).map((index) => deduped[index]);

    const all = [deduped[pillarIndex], ...subQuestions];
    return {
      id: slugify(deduped[pillarIndex].question),
      pillar: deduped[pillarIndex],
      subQuestions,
      seeds: [...new Set(all.map((question) => question.seed))],
      sources: [...new Set(all.map((question) => question.source))],
    } satisfies QuestionCluster;
  });

  // Biggest clusters first: most sub-questions = richest article.
  return sort(
    clusters,
    (a, b) => b.subQuestions.length - a.subQuestions.length,
  );
}

export function slugify(text: string): string {
  return normalizeQuestion(text).replace(/\s+/g, "-") || "question";
}

// ---------------------------------------------------------------------------
// Anti-cannibalization
// ---------------------------------------------------------------------------

export interface ExistingPage {
  url: string;
  title?: string;
  h1?: string;
}

export interface GscQueryUrl {
  query: string;
  url: string;
  clicks?: number;
  impressions?: number;
  position?: number;
}

export interface CannibalizationCheck {
  status: "already-targeted" | "new";
  /** Refresh the matched page instead of publishing a competing one. */
  action: "refresh" | "create";
  matchedUrl?: string;
  matchedTitle?: string;
  /** 0..1 best overlap found (1 = same question). */
  score: number;
  reason: string;
}

export interface CannibalizationOptions {
  /** Title/H1/slug Dice overlap at/above which a page already targets it. Default 0.5. */
  pageOverlapThreshold?: number;
  /** GSC query similarity at/above which Google already maps it to a URL. Default 0.7. */
  gscSimilarityThreshold?: number;
}

/**
 * Check a cluster's pillar (and sub-questions) against the site's existing
 * pages and a GSC query->URL map. A strong page match or a GSC query already
 * landing on a URL means "refresh that page", not "write a competing one".
 */
export function checkCannibalization(
  cluster: Pick<QuestionCluster, "pillar" | "subQuestions">,
  existingPages: ExistingPage[],
  gscQueryUrls: GscQueryUrl[] = [],
  options: CannibalizationOptions = {},
): CannibalizationCheck {
  const pageThreshold = options.pageOverlapThreshold ?? 0.5;
  const gscThreshold = options.gscSimilarityThreshold ?? 0.7;
  const questions = [cluster.pillar, ...cluster.subQuestions];

  let best: CannibalizationCheck = {
    status: "new",
    action: "create",
    score: 0,
    reason: "No existing page or GSC query overlaps this cluster.",
  };

  for (const page of existingPages) {
    const slug = slugFromUrl(page.url);
    const pageTokens = new Set([
      ...questionTokens(page.title ?? ""),
      ...questionTokens(page.h1 ?? ""),
      ...questionTokens(slug),
    ]);
    if (pageTokens.size === 0) continue;
    for (const question of questions) {
      const tokens = questionTokens(question.question);
      if (tokens.size === 0) continue;
      let shared = 0;
      for (const token of tokens) if (pageTokens.has(token)) shared++;
      // Dice coefficient: containment alone would flag a page titled just
      // "SEO" against every SEO question; Jaccard alone would miss a long
      // title that fully covers the question.
      const score = (2 * shared) / (tokens.size + pageTokens.size);
      if (score > best.score) {
        best = {
          status: score >= pageThreshold ? "already-targeted" : "new",
          action: score >= pageThreshold ? "refresh" : "create",
          matchedUrl: page.url,
          matchedTitle: page.title ?? page.h1,
          score,
          reason:
            score >= pageThreshold
              ? `Existing page overlaps "${question.question}" (${score.toFixed(2)} token overlap) — refresh it instead of publishing a competing article.`
              : `Closest page overlaps "${question.question}" only weakly (${score.toFixed(2)}).`,
        };
      }
    }
  }

  for (const row of gscQueryUrls) {
    for (const question of questions) {
      const score = questionSimilarity(row.query, question.question);
      if (score >= gscThreshold && score >= best.score) {
        best = {
          status: "already-targeted",
          action: "refresh",
          matchedUrl: row.url,
          score,
          reason: `GSC already maps "${row.query}" to ${row.url} — refresh that page for this cluster.`,
        };
      }
    }
  }

  if (best.status === "new") {
    // Keep the closest-match score for triage, drop the misleading match.
    return {
      ...best,
      matchedUrl: undefined,
      matchedTitle: undefined,
      action: "create",
    };
  }
  return best;
}

function slugFromUrl(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

// ---------------------------------------------------------------------------
// Content brief export
// ---------------------------------------------------------------------------

export interface ContentBriefOptions {
  primaryKeyword?: string;
  /** Internal-link targets to list; placeholders are emitted when omitted. */
  internalLinkTargets?: string[];
  cannibalization?: CannibalizationCheck;
  /** Filled in later from keyword data; placeholders when omitted. */
  trafficPotential?: {
    searchVolume?: number;
    ctr?: number;
    monthlyTrafficPotential?: number;
    keywordDifficulty?: number;
  };
}

/** Markdown brief for one cluster: H1, keyword, H2/FAQ sub-questions, links, schema. */
export function buildContentBrief(
  cluster: QuestionCluster,
  options: ContentBriefOptions = {},
): string {
  const pillar = ensureQuestionMark(cluster.pillar.question);
  const primaryKeyword =
    options.primaryKeyword ??
    cluster.pillar.seed ??
    normalizeQuestion(cluster.pillar.question);
  const traffic = options.trafficPotential ?? {};
  const schemaType = cluster.subQuestions.length >= 2 ? "FAQPage" : "Article";
  const linkTargets = options.internalLinkTargets?.length
    ? options.internalLinkTargets
    : [
        "TODO: link to the parent service/pillar page",
        "TODO: link to 2-3 related blog posts",
      ];

  const lines: string[] = [
    `# Content brief: ${pillar}`,
    "",
    `- **H1:** ${pillar}`,
    `- **Primary keyword:** ${primaryKeyword}`,
    `- **Seeds:** ${cluster.seeds.join(", ")}`,
    `- **Sources:** ${cluster.sources.join(", ")}`,
    `- **Schema type:** ${schemaType}${schemaType === "FAQPage" ? " (plus Article)" : ""}`,
  ];

  if (options.cannibalization) {
    const check = options.cannibalization;
    lines.push(
      check.status === "already-targeted"
        ? `- **Cannibalization:** already targeted — refresh ${check.matchedUrl ?? "the matched page"} instead of creating a new article.`
        : "- **Cannibalization:** new topic, no existing page targets it.",
    );
  }

  lines.push(
    "",
    "## Traffic potential (fill from keyword data)",
    "",
    `- Search volume: ${traffic.searchVolume ?? "TBD"}`,
    `- Expected CTR: ${traffic.ctr ?? "TBD"}`,
    `- Monthly traffic potential: ${traffic.monthlyTrafficPotential ?? "TBD"}`,
    `- Keyword difficulty: ${traffic.keywordDifficulty ?? "TBD"}`,
    "",
    "## Outline (H2 sub-questions)",
    "",
  );

  if (cluster.subQuestions.length === 0) {
    lines.push("- TODO: mine more sub-questions before writing.");
  } else {
    for (const sub of cluster.subQuestions) {
      lines.push(`### ${ensureQuestionMark(sub.question)}`);
      if (sub.answerSnippet) lines.push("", `> ${sub.answerSnippet}`);
      lines.push("");
    }
  }

  lines.push("## FAQ", "");
  for (const question of [cluster.pillar, ...cluster.subQuestions]) {
    lines.push(`- ${ensureQuestionMark(question.question)}`);
  }

  lines.push("", "## Internal links", "");
  for (const target of linkTargets) lines.push(`- ${target}`);
  lines.push("");

  return lines.join("\n");
}

function ensureQuestionMark(text: string): string {
  const trimmed = text.trim();
  return trimmed.endsWith("?") ? trimmed : `${trimmed}?`;
}
