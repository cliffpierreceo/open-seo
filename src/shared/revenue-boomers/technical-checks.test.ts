import { describe, expect, it } from "vitest";
import {
  analyzeRedirectChain,
  buildArticleSchema,
  buildBreadcrumbSchema,
  buildFaqSchema,
  buildLocalBusinessSchema,
  buildRedirectMap,
  checkAiCrawlers,
  checkImages,
  evaluateSecurityHeaders,
  parseRobotsTxt,
  testRobots,
  toJsonLdScriptTag,
  validateHreflang,
  validateSitemapRows,
} from "./technical-checks";

const codes = (findings: { code: string }[]) => findings.map((f) => f.code);

describe("evaluateSecurityHeaders", () => {
  it("flags a bare response and passes a hardened one", () => {
    const bare = codes(evaluateSecurityHeaders({}));
    expect(bare).toContain("csp-missing");
    expect(bare).toContain("hsts-missing");
    expect(bare).toContain("x-content-type-options-missing");
    expect(bare).toContain("frame-protection-missing");

    const hardened = evaluateSecurityHeaders({
      "Content-Security-Policy": "default-src 'self'; frame-ancestors 'self'",
      "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Permissions-Policy": "camera=()",
    });
    expect(hardened.filter((f) => f.severity === "warning")).toEqual([]);
    expect(codes(hardened)).toContain("security-headers-ok");
  });

  it("is case-insensitive and catches weak values", () => {
    const findings = codes(
      evaluateSecurityHeaders({
        "content-security-policy": "default-src * 'unsafe-inline'",
        "strict-transport-security": "max-age=3600",
        "x-frame-options": "ALLOWALL",
        "referrer-policy": "unsafe-url",
      }),
    );
    expect(findings).toContain("csp-wildcard");
    expect(findings).toContain("csp-unsafe-inline");
    expect(findings).toContain("hsts-max-age-short");
    expect(findings).toContain("x-frame-options-invalid");
    expect(findings).toContain("referrer-policy-unsafe");
  });
});

describe("validateHreflang", () => {
  it("catches missing return tags, bad codes, and canonical conflicts", () => {
    const findings = validateHreflang([
      {
        url: "https://example.com/en/",
        canonical: "https://example.com/en/",
        alternates: [
          { lang: "en", href: "https://example.com/en/" },
          { lang: "es", href: "https://example.com/es/" },
          { lang: "english", href: "https://example.com/en/" },
        ],
      },
      {
        url: "https://example.com/es/",
        canonical: "https://example.com/en/",
        alternates: [{ lang: "es", href: "https://example.com/es/" }],
      },
    ]);
    const found = codes(findings);
    expect(found).toContain("hreflang-missing-return-tag");
    expect(found).toContain("hreflang-invalid-lang");
    expect(found).toContain("hreflang-canonical-conflict");
    expect(found).toContain("hreflang-missing-x-default");
  });

  it("passes a complete reciprocal set", () => {
    const alternates = [
      { lang: "en-US", href: "https://example.com/" },
      { lang: "es-ES", href: "https://example.com/es/" },
      { lang: "x-default", href: "https://example.com/" },
    ];
    const findings = validateHreflang([
      { url: "https://example.com/", alternates },
      { url: "https://example.com/es/", alternates },
    ]);
    expect(findings).toEqual([]);
  });
});

describe("validateSitemapRows", () => {
  it("flags non-200, canonicalized, noindex, and future-lastmod rows", () => {
    const findings = validateSitemapRows(
      [
        { url: "https://example.com/ok", status: 200, lastmod: "2026-01-01" },
        { url: "https://example.com/gone", status: 404 },
        {
          url: "https://example.com/old",
          status: 200,
          canonical: "https://example.com/new",
        },
        { url: "https://example.com/hidden", status: 200, noindex: true },
        {
          url: "https://example.com/future",
          status: 200,
          lastmod: "2999-01-01",
        },
        { url: "https://example.com/ok", status: 200 },
      ],
      new Date("2026-06-01"),
    );
    const found = codes(findings);
    expect(found).toContain("sitemap-non-200");
    expect(found).toContain("sitemap-canonical-mismatch");
    expect(found).toContain("sitemap-noindex-url");
    expect(found).toContain("sitemap-lastmod-future");
    expect(found).toContain("sitemap-duplicate-url");
  });
});

describe("robots.txt", () => {
  const robots = `
User-agent: *
Disallow: /private/
Allow: /private/public.html
Disallow: /tmp$

User-agent: GPTBot
Disallow: /

User-agent: Googlebot
User-agent: Bingbot
Disallow: /search
Crawl-delay: 5

Sitemap: https://example.com/sitemap.xml
`;

  it("parses groups, shared user-agents, crawl-delay, and sitemaps", () => {
    const parsed = parseRobotsTxt(robots);
    expect(parsed.sitemaps).toEqual(["https://example.com/sitemap.xml"]);
    const shared = parsed.groups.find((g) => g.userAgents.includes("Bingbot"));
    expect(shared?.userAgents).toEqual(["Googlebot", "Bingbot"]);
    expect(shared?.crawlDelay).toBe(5);
  });

  it("longest rule wins, Allow wins ties, $ anchors the end", () => {
    expect(testRobots(robots, "Googlebot", "/private/x").allowed).toBe(true);
    // Googlebot group has no /private rule, so only its own group applies.
    expect(testRobots(robots, "SomeBot", "/private/x").allowed).toBe(false);
    expect(testRobots(robots, "SomeBot", "/private/public.html").allowed).toBe(
      true,
    );
    expect(testRobots(robots, "SomeBot", "/tmp").allowed).toBe(false);
    expect(testRobots(robots, "SomeBot", "/tmpfile").allowed).toBe(true);
    expect(
      testRobots(robots, "SomeBot", "https://example.com/ok").allowed,
    ).toBe(true);
  });

  it("specific AI-crawler group beats the wildcard group", () => {
    const results = checkAiCrawlers(robots, "/");
    const gpt = results.find((r) => r.userAgent === "GPTBot");
    const claude = results.find((r) => r.userAgent === "ClaudeBot");
    expect(gpt?.allowed).toBe(false);
    expect(gpt?.matchedGroup).toBe("GPTBot");
    expect(claude?.allowed).toBe(true); // falls back to * group
    expect(claude?.matchedGroup).toBe("*");
  });

  it("empty Disallow allows everything; wildcards match", () => {
    const open = "User-agent: *\nDisallow:\n";
    expect(testRobots(open, "GPTBot", "/anything").allowed).toBe(true);
    const wild = "User-agent: *\nDisallow: /*.pdf$\n";
    expect(testRobots(wild, "GPTBot", "/files/a.pdf").allowed).toBe(false);
    expect(testRobots(wild, "GPTBot", "/files/a.pdf?x=1").allowed).toBe(true);
  });
});

describe("redirects", () => {
  it("detects loops, long chains, and https downgrades", () => {
    const loop = analyzeRedirectChain([
      { url: "https://a.com/", status: 301, location: "https://a.com/b" },
      { url: "https://a.com/b", status: 301, location: "https://a.com/" },
      { url: "https://a.com/", status: 301, location: "https://a.com/b" },
    ]);
    expect(loop.isLoop).toBe(true);
    expect(codes(loop.findings)).toContain("redirect-loop");

    const downgrade = analyzeRedirectChain([
      { url: "https://a.com/", status: 302, location: "http://a.com/" },
      { url: "http://a.com/", status: 200 },
    ]);
    expect(codes(downgrade.findings)).toContain("redirect-https-downgrade");
    expect(codes(downgrade.findings)).toContain("redirect-temporary");
    expect(downgrade.finalUrl).toBe("http://a.com/");
  });

  it("buildRedirectMap collapses chains and excludes loops/self/conflicts", () => {
    const { entries, csv, findings } = buildRedirectMap([
      { from: "/a", to: "/b" },
      { from: "/b", to: "/c" },
      { from: "/x", to: "/y" },
      { from: "/y", to: "/x" },
      { from: "/self", to: "/self" },
      { from: "/a", to: "/elsewhere" },
      { from: "/comma,path", to: "/ok" },
    ]);
    expect(entries).toContainEqual({ from: "/a", to: "/c", status: 301 });
    expect(entries).toContainEqual({ from: "/b", to: "/c", status: 301 });
    expect(entries.some((e) => e.from === "/x")).toBe(false);
    expect(codes(findings)).toContain("redirect-loop");
    expect(codes(findings)).toContain("redirect-self");
    expect(codes(findings)).toContain("redirect-conflict");
    expect(csv).toContain('"/comma,path",/ok,301');
    expect(csv.split("\n")[0]).toBe("from,to,status");
  });
});

describe("checkImages", () => {
  it("flags alt, filename, size, format, and lazy problems", () => {
    const findings = checkImages([
      {
        src: "/img/IMG_1234.png",
        alt: null,
        fileSizeBytes: 900_000,
        loading: "lazy",
        aboveFold: true,
      },
      {
        src: "/img/blue-widget.webp",
        alt: "Blue widget on a workbench",
        width: 800,
        height: 600,
        fileSizeBytes: 80_000,
        loading: "lazy",
        aboveFold: false,
      },
    ]);
    const found = codes(findings);
    expect(found).toContain("image-alt-missing");
    expect(found).toContain("image-filename-generic");
    expect(found).toContain("image-dimensions-missing");
    expect(found).toContain("image-oversized");
    expect(found).toContain("image-format-legacy");
    expect(found).toContain("image-lazy-above-fold");
    // The good image contributes nothing.
    expect(findings.every((f) => f.target?.includes("IMG_1234"))).toBe(true);
  });
});

describe("JSON-LD builders", () => {
  it("builds typed schemas and a breakout-proof script tag", () => {
    const article = buildArticleSchema({
      headline: "Hello </script><script>alert(1)</script>",
      url: "https://example.com/post",
      authorName: "Cliff Pierre",
      datePublished: "2026-12-01",
    });
    expect(article["@type"]).toBe("Article");
    expect(article.dateModified).toBe("2026-12-01");
    const tag = toJsonLdScriptTag(article);
    expect(tag.startsWith('<script type="application/ld+json">')).toBe(true);
    // Only the real closing tag may appear literally.
    expect(tag.match(/<\/script>/g)).toHaveLength(1);

    expect(
      buildFaqSchema([{ question: "Q?", answer: "A." }]).mainEntity,
    ).toEqual([
      {
        "@type": "Question",
        name: "Q?",
        acceptedAnswer: { "@type": "Answer", text: "A." },
      },
    ]);
    const crumbs = buildBreadcrumbSchema([
      { name: "Home", url: "https://example.com/" },
      { name: "SEO", url: "https://example.com/seo" },
    ]);
    expect(
      (crumbs.itemListElement as { position: number }[]).map((i) => i.position),
    ).toEqual([1, 2]);
    const biz = buildLocalBusinessSchema({
      name: "Acme Plumbing",
      type: "Plumber",
      address: { addressLocality: "Las Vegas", addressRegion: "NV" },
    });
    expect(biz["@type"]).toBe("Plumber");
    expect((biz.address as { addressCountry: string }).addressCountry).toBe(
      "US",
    );
  });
});
