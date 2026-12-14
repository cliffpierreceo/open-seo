/* eslint-disable max-lines -- Revenue Boomers agency module: check catalogue colocated to keep the fork surface isolated. */
import { sort } from "remeda";
// Pure, client-safe technical SEO checks for Revenue Boomers.
// No dependencies: every check is a small own implementation over plain
// input data (header maps, crawl rows, robots.txt text), so callers can
// feed it data from any fetcher/crawler.

export type Severity = "error" | "warning" | "info" | "pass";

export interface Finding {
  code: string;
  severity: Severity;
  message: string;
  /** URL / header / row the finding is about, when applicable. */
  target?: string;
}

function finding(
  code: string,
  severity: Severity,
  message: string,
  target?: string,
): Finding {
  return target === undefined
    ? { code, severity, message }
    : { code, severity, message, target };
}

export function summarizeFindings(
  findings: Finding[],
): Record<Severity, number> {
  const counts: Record<Severity, number> = {
    error: 0,
    warning: 0,
    info: 0,
    pass: 0,
  };
  for (const f of findings) counts[f.severity] += 1;
  return counts;
}

// ---------------------------------------------------------------------------
// Security headers
// ---------------------------------------------------------------------------

export type HeaderMap = Record<string, string | string[] | undefined>;

function headerValue(headers: HeaderMap, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted && value !== undefined) {
      return Array.isArray(value) ? value.join(", ") : value;
    }
  }
  return undefined;
}

export function evaluateSecurityHeaders(headers: HeaderMap): Finding[] {
  const findings: Finding[] = [];

  const csp = headerValue(headers, "content-security-policy");
  if (!csp) {
    findings.push(
      finding("csp-missing", "warning", "No Content-Security-Policy header."),
    );
  } else {
    if (/'unsafe-inline'/.test(csp)) {
      findings.push(
        finding(
          "csp-unsafe-inline",
          "warning",
          "Content-Security-Policy allows 'unsafe-inline'.",
        ),
      );
    }
    if (/'unsafe-eval'/.test(csp)) {
      findings.push(
        finding(
          "csp-unsafe-eval",
          "warning",
          "Content-Security-Policy allows 'unsafe-eval'.",
        ),
      );
    }
    if (/(?:^|[\s;])\*(?:[\s;]|$)/.test(csp)) {
      findings.push(
        finding(
          "csp-wildcard",
          "warning",
          "Content-Security-Policy contains a bare * source.",
        ),
      );
    }
    if (
      !/frame-ancestors/i.test(csp) &&
      !headerValue(headers, "x-frame-options")
    ) {
      findings.push(
        finding(
          "frame-protection-missing",
          "warning",
          "No frame-ancestors directive and no X-Frame-Options header (clickjacking risk).",
        ),
      );
    }
  }

  const hsts = headerValue(headers, "strict-transport-security");
  if (!hsts) {
    findings.push(
      finding(
        "hsts-missing",
        "warning",
        "No Strict-Transport-Security header.",
      ),
    );
  } else {
    const maxAge = /max-age\s*=\s*(\d+)/i.exec(hsts);
    if (!maxAge || Number(maxAge[1]) < 31_536_000) {
      findings.push(
        finding(
          "hsts-max-age-short",
          "warning",
          "Strict-Transport-Security max-age is missing or under one year (31536000).",
        ),
      );
    }
    if (!/includeSubDomains/i.test(hsts)) {
      findings.push(
        finding(
          "hsts-no-subdomains",
          "info",
          "Strict-Transport-Security does not include includeSubDomains.",
        ),
      );
    }
  }

  const xfo = headerValue(headers, "x-frame-options");
  if (xfo && !/^(deny|sameorigin)$/i.test(xfo.trim())) {
    findings.push(
      finding(
        "x-frame-options-invalid",
        "warning",
        `X-Frame-Options value "${xfo}" is not DENY or SAMEORIGIN.`,
      ),
    );
  } else if (!xfo && csp && /frame-ancestors/i.test(csp)) {
    findings.push(
      finding(
        "frame-protection-csp",
        "pass",
        "Clickjacking protection provided by CSP frame-ancestors.",
      ),
    );
  } else if (!xfo && !csp) {
    // Already covered by csp-missing; still name the framing gap explicitly.
    findings.push(
      finding(
        "frame-protection-missing",
        "warning",
        "No X-Frame-Options header and no CSP frame-ancestors directive (clickjacking risk).",
      ),
    );
  }

  const xcto = headerValue(headers, "x-content-type-options");
  if (!xcto) {
    findings.push(
      finding(
        "x-content-type-options-missing",
        "warning",
        "No X-Content-Type-Options header (expected: nosniff).",
      ),
    );
  } else if (xcto.trim().toLowerCase() !== "nosniff") {
    findings.push(
      finding(
        "x-content-type-options-invalid",
        "warning",
        `X-Content-Type-Options value "${xcto}" is not "nosniff".`,
      ),
    );
  }

  const referrer = headerValue(headers, "referrer-policy");
  if (!referrer) {
    findings.push(
      finding("referrer-policy-missing", "info", "No Referrer-Policy header."),
    );
  } else if (/unsafe-url/i.test(referrer)) {
    findings.push(
      finding(
        "referrer-policy-unsafe",
        "warning",
        "Referrer-Policy is unsafe-url, which leaks full URLs to other origins.",
      ),
    );
  }

  if (!headerValue(headers, "permissions-policy")) {
    findings.push(
      finding(
        "permissions-policy-missing",
        "info",
        "No Permissions-Policy header.",
      ),
    );
  }

  if (findings.every((f) => f.severity === "pass" || f.severity === "info")) {
    findings.push(
      finding("security-headers-ok", "pass", "Core security headers present."),
    );
  }
  return findings;
}

// ---------------------------------------------------------------------------
// hreflang
// ---------------------------------------------------------------------------

export interface HreflangAlternate {
  lang: string;
  href: string;
}

export interface HreflangPage {
  url: string;
  alternates: HreflangAlternate[];
  canonical?: string;
}

const LANG_RE = /^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|\d{3}))?$/;

export function isValidHreflangCode(lang: string): boolean {
  return lang === "x-default" || LANG_RE.test(lang);
}

export function validateHreflang(pages: HreflangPage[]): Finding[] {
  const findings: Finding[] = [];
  const byUrl = new Map(pages.map((p) => [p.url, p]));

  for (const page of pages) {
    const seenLangs = new Set<string>();
    let hasSelf = false;
    let hasXDefault = false;

    for (const alt of page.alternates) {
      if (!isValidHreflangCode(alt.lang)) {
        findings.push(
          finding(
            "hreflang-invalid-lang",
            "error",
            `Invalid hreflang code "${alt.lang}" (expected e.g. en, en-US, x-default).`,
            page.url,
          ),
        );
      }
      if (seenLangs.has(alt.lang)) {
        findings.push(
          finding(
            "hreflang-duplicate-lang",
            "error",
            `Duplicate hreflang "${alt.lang}" on one page.`,
            page.url,
          ),
        );
      }
      seenLangs.add(alt.lang);
      if (!/^https?:\/\//i.test(alt.href)) {
        findings.push(
          finding(
            "hreflang-not-absolute",
            "error",
            `hreflang href "${alt.href}" is not an absolute URL.`,
            page.url,
          ),
        );
      }
      if (alt.href === page.url) hasSelf = true;
      if (alt.lang === "x-default") hasXDefault = true;

      // Return-tag check: the target page, if we know it, must link back.
      const target = byUrl.get(alt.href);
      if (target && alt.href !== page.url) {
        if (!target.alternates.some((a) => a.href === page.url)) {
          findings.push(
            finding(
              "hreflang-missing-return-tag",
              "error",
              `${alt.href} does not link back to ${page.url} (missing return tag).`,
              page.url,
            ),
          );
        }
      }
    }

    if (page.alternates.length > 0 && !hasSelf) {
      findings.push(
        finding(
          "hreflang-missing-self",
          "error",
          "Page has hreflang alternates but no self-referencing entry.",
          page.url,
        ),
      );
    }
    if (page.alternates.length > 1 && !hasXDefault) {
      findings.push(
        finding(
          "hreflang-missing-x-default",
          "info",
          "No x-default hreflang entry for unmatched languages/regions.",
          page.url,
        ),
      );
    }
    if (
      page.canonical &&
      page.canonical !== page.url &&
      page.alternates.length > 0
    ) {
      findings.push(
        finding(
          "hreflang-canonical-conflict",
          "error",
          `Canonical points to ${page.canonical} while the page declares hreflang alternates; hreflang should be on the canonical URL.`,
          page.url,
        ),
      );
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------
// Sitemap rows
// ---------------------------------------------------------------------------

export interface SitemapRow {
  url: string;
  status?: number;
  canonical?: string;
  lastmod?: string;
  /** false, or noindex=true, means the URL should not be in a sitemap. */
  indexable?: boolean;
  noindex?: boolean;
}

export function validateSitemapRows(
  rows: SitemapRow[],
  now: Date = new Date(),
): Finding[] {
  const findings: Finding[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    if (seen.has(row.url)) {
      findings.push(
        finding(
          "sitemap-duplicate-url",
          "warning",
          "Duplicate URL in sitemap.",
          row.url,
        ),
      );
    }
    seen.add(row.url);

    if (row.status !== undefined && row.status !== 200) {
      findings.push(
        finding(
          "sitemap-non-200",
          "error",
          `Sitemap URL returns HTTP ${row.status}; only 200 URLs belong in a sitemap.`,
          row.url,
        ),
      );
    }
    if (row.canonical && row.canonical !== row.url) {
      findings.push(
        finding(
          "sitemap-canonical-mismatch",
          "error",
          `Sitemap URL canonicalizes to ${row.canonical}.`,
          row.url,
        ),
      );
    }
    if (row.indexable === false || row.noindex === true) {
      findings.push(
        finding(
          "sitemap-noindex-url",
          "error",
          "Non-indexable (noindex) URL listed in sitemap.",
          row.url,
        ),
      );
    }
    if (row.lastmod !== undefined) {
      const parsed = new Date(row.lastmod);
      if (Number.isNaN(parsed.getTime())) {
        findings.push(
          finding(
            "sitemap-lastmod-invalid",
            "warning",
            `lastmod "${row.lastmod}" is not a valid date.`,
            row.url,
          ),
        );
      } else if (parsed.getTime() > now.getTime()) {
        findings.push(
          finding(
            "sitemap-lastmod-future",
            "warning",
            `lastmod "${row.lastmod}" is in the future.`,
            row.url,
          ),
        );
      }
    }
    if (!row.url.startsWith("https://")) {
      findings.push(
        finding(
          "sitemap-not-https",
          "info",
          "Sitemap URL is not https.",
          row.url,
        ),
      );
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------
// robots.txt parser + tester
// ---------------------------------------------------------------------------

export interface RobotsRule {
  type: "allow" | "disallow";
  path: string;
}

export interface RobotsGroup {
  userAgents: string[];
  rules: RobotsRule[];
  crawlDelay?: number;
}

export interface ParsedRobots {
  groups: RobotsGroup[];
  sitemaps: string[];
}

export function parseRobotsTxt(text: string): ParsedRobots {
  const groups: RobotsGroup[] = [];
  const sitemaps: string[] = [];
  let current: RobotsGroup | null = null;
  let currentHasRules = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (field === "sitemap") {
      if (value) sitemaps.push(value);
      continue;
    }
    if (field === "user-agent") {
      // A user-agent line after rules starts a new group; consecutive
      // user-agent lines belong to the same group.
      if (!current || currentHasRules) {
        current = { userAgents: [], rules: [] };
        groups.push(current);
        currentHasRules = false;
      }
      current.userAgents.push(value);
      continue;
    }
    if (!current) continue;
    if (field === "allow" || field === "disallow") {
      current.rules.push({ type: field, path: value });
      currentHasRules = true;
    } else if (field === "crawl-delay") {
      const delay = Number(value);
      if (!Number.isNaN(delay)) current.crawlDelay = delay;
      currentHasRules = true;
    }
  }
  return { groups, sitemaps };
}

/** robots.txt pattern match: `*` is a wildcard, trailing `$` anchors the end. */
export function robotsPatternMatches(pattern: string, path: string): boolean {
  if (pattern === "") return false; // empty Disallow = allow everything
  let regexSource = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") regexSource += ".*";
    else if (ch === "$" && i === pattern.length - 1) regexSource += "$";
    else regexSource += ch.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(regexSource).test(path);
}

export interface RobotsTestResult {
  allowed: boolean;
  userAgent: string;
  path: string;
  /** The group whose rules decided the result ("*" when the wildcard group). */
  matchedGroup: string | null;
  matchedRule: RobotsRule | null;
}

function pathOf(urlOrPath: string): string {
  if (/^https?:\/\//i.test(urlOrPath)) {
    try {
      const url = new URL(urlOrPath);
      return url.pathname + url.search;
    } catch {
      return urlOrPath;
    }
  }
  return urlOrPath.startsWith("/") ? urlOrPath : `/${urlOrPath}`;
}

export function testRobots(
  robots: ParsedRobots | string,
  userAgent: string,
  urlOrPath: string,
): RobotsTestResult {
  const parsed = typeof robots === "string" ? parseRobotsTxt(robots) : robots;
  const path = pathOf(urlOrPath);
  const ua = userAgent.toLowerCase();

  // Most specific matching group wins: longest user-agent token that is a
  // substring of the crawler's UA string; "*" is the fallback.
  let best: { group: RobotsGroup; token: string } | null = null;
  for (const group of parsed.groups) {
    for (const token of group.userAgents) {
      const t = token.toLowerCase();
      if (t === "*") {
        if (!best) best = { group, token };
      } else if (ua.includes(t)) {
        if (!best || best.token === "*" || t.length > best.token.length) {
          best = { group, token };
        }
      }
    }
  }
  if (!best) {
    return {
      allowed: true,
      userAgent,
      path,
      matchedGroup: null,
      matchedRule: null,
    };
  }

  // Longest matching rule wins; Allow wins ties (per RFC 9309).
  let matched: RobotsRule | null = null;
  for (const rule of best.group.rules) {
    if (!robotsPatternMatches(rule.path, path)) continue;
    if (
      !matched ||
      rule.path.length > matched.path.length ||
      (rule.path.length === matched.path.length && rule.type === "allow")
    ) {
      matched = rule;
    }
  }
  return {
    allowed: matched ? matched.type === "allow" : true,
    userAgent,
    path,
    matchedGroup: best.token,
    matchedRule: matched,
  };
}

export const AI_CRAWLERS = [
  "GPTBot",
  "ChatGPT-User",
  "ClaudeBot",
  "Claude-Web",
  "PerplexityBot",
  "Google-Extended",
  "CCBot",
  "Applebot-Extended",
  "Bytespider",
  "meta-externalagent",
] as const;

export function checkAiCrawlers(
  robots: ParsedRobots | string,
  urlOrPath = "/",
): RobotsTestResult[] {
  return AI_CRAWLERS.map((bot) => testRobots(robots, bot, urlOrPath));
}

// ---------------------------------------------------------------------------
// Redirects
// ---------------------------------------------------------------------------

export interface RedirectHop {
  url: string;
  status: number;
  location?: string;
}

export interface RedirectChainResult {
  hops: number;
  finalUrl: string | null;
  isLoop: boolean;
  findings: Finding[];
}

export function analyzeRedirectChain(hops: RedirectHop[]): RedirectChainResult {
  const findings: Finding[] = [];
  const seen = new Map<string, number>();
  let isLoop = false;

  hops.forEach((hop, i) => {
    if (seen.has(hop.url)) {
      isLoop = true;
      findings.push(
        finding(
          "redirect-loop",
          "error",
          `Redirect loop: ${hop.url} appears again at hop ${i + 1}.`,
          hop.url,
        ),
      );
    }
    seen.set(hop.url, i);

    const isRedirect = hop.status >= 300 && hop.status < 400;
    if (isRedirect && (hop.status === 302 || hop.status === 307)) {
      findings.push(
        finding(
          "redirect-temporary",
          "info",
          `Temporary redirect (${hop.status}) at ${hop.url}; use 301/308 for permanent moves.`,
          hop.url,
        ),
      );
    }
    if (isRedirect && hop.location) {
      if (
        hop.url.startsWith("https://") &&
        hop.location.startsWith("http://")
      ) {
        findings.push(
          finding(
            "redirect-https-downgrade",
            "error",
            `Redirect downgrades https to http: ${hop.url} -> ${hop.location}`,
            hop.url,
          ),
        );
      }
    }
    if (isRedirect && !hop.location) {
      findings.push(
        finding(
          "redirect-missing-location",
          "error",
          `Redirect (${hop.status}) at ${hop.url} has no Location target.`,
          hop.url,
        ),
      );
    }
  });

  const redirectCount = hops.filter(
    (h) => h.status >= 300 && h.status < 400,
  ).length;
  if (redirectCount > 5) {
    findings.push(
      finding(
        "redirect-chain-too-long",
        "error",
        `Redirect chain has ${redirectCount} hops (over 5); search engines may stop following it.`,
      ),
    );
  } else if (redirectCount > 2) {
    findings.push(
      finding(
        "redirect-chain-long",
        "warning",
        `Redirect chain has ${redirectCount} hops; point the first URL straight at the final one.`,
      ),
    );
  }

  const last = hops[hops.length - 1];
  if (last && last.status >= 400) {
    findings.push(
      finding(
        "redirect-final-error",
        "error",
        `Redirect chain ends in HTTP ${last.status} at ${last.url}.`,
        last.url,
      ),
    );
  }
  return {
    hops: redirectCount,
    finalUrl: last ? (last.location ?? last.url) : null,
    isLoop,
    findings,
  };
}

export interface RedirectPair {
  from: string;
  to: string;
  status?: number;
}

function csvCell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/**
 * Build a cleaned old->new redirect map: duplicates dropped, self-redirects
 * and loops reported and excluded, chains collapsed (A->B, B->C becomes
 * A->C and B->C). Returns CSV ready to hand to a dev / import tool.
 */
export function buildRedirectMap(pairs: RedirectPair[]): {
  entries: Required<RedirectPair>[];
  csv: string;
  findings: Finding[];
} {
  const findings: Finding[] = [];
  const direct = new Map<string, Required<RedirectPair>>();

  for (const pair of pairs) {
    const entry = { from: pair.from, to: pair.to, status: pair.status ?? 301 };
    if (entry.from === entry.to) {
      findings.push(
        finding(
          "redirect-self",
          "error",
          "Self-redirect excluded.",
          entry.from,
        ),
      );
      continue;
    }
    const existing = direct.get(entry.from);
    if (existing) {
      if (existing.to !== entry.to) {
        findings.push(
          finding(
            "redirect-conflict",
            "error",
            `Conflicting targets for ${entry.from}: ${existing.to} vs ${entry.to}; kept the first.`,
            entry.from,
          ),
        );
      }
      continue;
    }
    direct.set(entry.from, entry);
  }

  const entries: Required<RedirectPair>[] = [];
  for (const entry of direct.values()) {
    // Follow the chain to its end, watching for loops.
    const visited = new Set<string>([entry.from]);
    let target = entry.to;
    let loop = false;
    while (direct.has(target)) {
      if (visited.has(target)) {
        loop = true;
        break;
      }
      visited.add(target);
      target = direct.get(target)!.to;
    }
    if (loop || target === entry.from) {
      findings.push(
        finding(
          "redirect-loop",
          "error",
          `Redirect loop involving ${entry.from}; excluded from map.`,
          entry.from,
        ),
      );
      continue;
    }
    entries.push({ ...entry, to: target });
  }

  const sortedEntries = sort(entries, (a, b) => a.from.localeCompare(b.from));
  const csv = [
    "from,to,status",
    ...sortedEntries.map((e) =>
      [csvCell(e.from), csvCell(e.to), String(e.status)].join(","),
    ),
  ].join("\n");
  return { entries: sortedEntries, csv, findings };
}

// ---------------------------------------------------------------------------
// Image SEO
// ---------------------------------------------------------------------------

export interface ImageRow {
  src: string;
  alt?: string | null;
  decorative?: boolean;
  width?: number;
  height?: number;
  fileSizeBytes?: number;
  format?: string;
  loading?: "lazy" | "eager" | string;
  aboveFold?: boolean;
}

const GENERIC_FILENAME_RE =
  /^(img|image|photo|pic|dsc|screenshot|untitled|file)[-_]?\d*$/i;

export function checkImages(images: ImageRow[]): Finding[] {
  const findings: Finding[] = [];

  for (const img of images) {
    const filename = (img.src.split("/").pop() ?? img.src).split("?")[0];
    const base = filename.replace(/\.[a-z0-9]+$/i, "");
    const ext = (img.format ?? filename.split(".").pop() ?? "").toLowerCase();

    if ((img.alt === undefined || img.alt === null) && !img.decorative) {
      findings.push(
        finding(
          "image-alt-missing",
          "error",
          "Image has no alt attribute.",
          img.src,
        ),
      );
    } else if (img.alt === "" && !img.decorative) {
      findings.push(
        finding(
          "image-alt-empty",
          "warning",
          "Image alt is empty but the image is not marked decorative.",
          img.src,
        ),
      );
    } else if (img.alt && img.alt.length > 125) {
      findings.push(
        finding(
          "image-alt-too-long",
          "info",
          `Alt text is ${img.alt.length} characters; keep it under ~125.`,
          img.src,
        ),
      );
    }

    if (GENERIC_FILENAME_RE.test(base)) {
      findings.push(
        finding(
          "image-filename-generic",
          "info",
          `Generic image filename "${filename}"; use descriptive words.`,
          img.src,
        ),
      );
    }
    if (/[ _]/.test(base)) {
      findings.push(
        finding(
          "image-filename-separators",
          "info",
          `Image filename "${filename}" contains spaces/underscores; use hyphens.`,
          img.src,
        ),
      );
    }
    if (!img.width || !img.height) {
      findings.push(
        finding(
          "image-dimensions-missing",
          "warning",
          "Image has no width/height (layout shift risk).",
          img.src,
        ),
      );
    }
    if (img.fileSizeBytes !== undefined) {
      if (img.fileSizeBytes > 500_000) {
        findings.push(
          finding(
            "image-oversized",
            "error",
            `Image is ${Math.round(img.fileSizeBytes / 1000)} KB (over 500 KB).`,
            img.src,
          ),
        );
      } else if (img.fileSizeBytes > 200_000) {
        findings.push(
          finding(
            "image-large",
            "warning",
            `Image is ${Math.round(img.fileSizeBytes / 1000)} KB (over 200 KB).`,
            img.src,
          ),
        );
      }
    }
    if (["jpg", "jpeg", "png", "gif", "bmp"].includes(ext)) {
      findings.push(
        finding(
          "image-format-legacy",
          "info",
          `Image format "${ext}" could usually be WebP/AVIF for a smaller file.`,
          img.src,
        ),
      );
    }
    if (img.aboveFold && img.loading === "lazy") {
      findings.push(
        finding(
          "image-lazy-above-fold",
          "warning",
          "Above-the-fold image is lazy-loaded; it should load eagerly.",
          img.src,
        ),
      );
    }
    if (img.aboveFold === false && img.loading !== "lazy") {
      findings.push(
        finding(
          "image-not-lazy",
          "info",
          "Below-the-fold image is not lazy-loaded.",
          img.src,
        ),
      );
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------
// JSON-LD schema builders (plain objects + script tag string)
// ---------------------------------------------------------------------------

export type JsonLd = Record<string, unknown>;

function stripUndefined(obj: JsonLd): JsonLd {
  const out: JsonLd = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

export interface ArticleInput {
  headline: string;
  description?: string;
  url: string;
  image?: string;
  authorName: string;
  authorUrl?: string;
  publisherName?: string;
  publisherLogo?: string;
  datePublished: string;
  dateModified?: string;
}

export function buildArticleSchema(input: ArticleInput): JsonLd {
  return stripUndefined({
    "@context": "https://schema.org",
    "@type": "Article",
    headline: input.headline,
    description: input.description,
    url: input.url,
    mainEntityOfPage: input.url,
    image: input.image,
    author: stripUndefined({
      "@type": "Person",
      name: input.authorName,
      url: input.authorUrl,
    }),
    publisher: input.publisherName
      ? stripUndefined({
          "@type": "Organization",
          name: input.publisherName,
          logo: input.publisherLogo
            ? { "@type": "ImageObject", url: input.publisherLogo }
            : undefined,
        })
      : undefined,
    datePublished: input.datePublished,
    dateModified: input.dateModified ?? input.datePublished,
  });
}

export function buildFaqSchema(
  faqs: { question: string; answer: string }[],
): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqs.map((faq) => ({
      "@type": "Question",
      name: faq.question,
      acceptedAnswer: { "@type": "Answer", text: faq.answer },
    })),
  };
}

export interface LocalBusinessInput {
  name: string;
  url?: string;
  telephone?: string;
  priceRange?: string;
  address: {
    streetAddress?: string;
    addressLocality: string;
    addressRegion: string;
    postalCode?: string;
    addressCountry?: string;
  };
  geo?: { latitude: number; longitude: number };
  openingHours?: string[];
  sameAs?: string[];
  /** schema.org subtype, e.g. "Plumber", "Electrician". Defaults LocalBusiness. */
  type?: string;
}

export function buildLocalBusinessSchema(input: LocalBusinessInput): JsonLd {
  return stripUndefined({
    "@context": "https://schema.org",
    "@type": input.type ?? "LocalBusiness",
    name: input.name,
    url: input.url,
    telephone: input.telephone,
    priceRange: input.priceRange,
    address: stripUndefined({
      "@type": "PostalAddress",
      streetAddress: input.address.streetAddress,
      addressLocality: input.address.addressLocality,
      addressRegion: input.address.addressRegion,
      postalCode: input.address.postalCode,
      addressCountry: input.address.addressCountry ?? "US",
    }),
    geo: input.geo
      ? {
          "@type": "GeoCoordinates",
          latitude: input.geo.latitude,
          longitude: input.geo.longitude,
        }
      : undefined,
    openingHours: input.openingHours,
    sameAs: input.sameAs,
  });
}

export function buildBreadcrumbSchema(
  items: { name: string; url: string }[],
): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: item.name,
      item: item.url,
    })),
  };
}

export function buildHowToSchema(input: {
  name: string;
  description?: string;
  totalTime?: string;
  steps: { name: string; text: string; url?: string }[];
}): JsonLd {
  return stripUndefined({
    "@context": "https://schema.org",
    "@type": "HowTo",
    name: input.name,
    description: input.description,
    totalTime: input.totalTime,
    step: input.steps.map((step, i) =>
      stripUndefined({
        "@type": "HowToStep",
        position: i + 1,
        name: step.name,
        text: step.text,
        url: step.url,
      }),
    ),
  });
}

/**
 * Serialize a schema object as a script tag. `<` is escaped so a string
 * value can never break out of the tag with a literal `</script>`.
 */
export function toJsonLdScriptTag(schema: JsonLd): string {
  const json = JSON.stringify(schema, null, 2).replace(/</g, "\\u003c");
  return `<script type="application/ld+json">\n${json}\n</script>`;
}
