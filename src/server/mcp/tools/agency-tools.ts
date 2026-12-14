/* eslint-disable max-lines -- Revenue Boomers agency module: all agency MCP tools colocated to keep the fork surface isolated. */
import { z } from "zod";
import {
  getAgencyProviderStatus,
  mineQuestions,
} from "@/server/features/revenue-boomers/agencyToolsService";
import {
  mapSiteWithFirecrawl,
  scrapeUrlWithFirecrawl,
} from "@/server/features/revenue-boomers/firecrawlProvider";
import {
  getCommonCrawlCaptures,
  getCruxRecord,
  getPageSpeedInsights,
  getWaybackCaptures,
} from "@/server/features/revenue-boomers/freeApiProviders";
import type {
  FetchLike,
  ProviderEnv,
  ProviderResult,
} from "@/server/features/revenue-boomers/freeDataProviders";
import { freeLlmChat } from "@/server/features/revenue-boomers/freellmProvider";
import {
  groqChat,
  jevDecide,
  openRouterLaneChat,
} from "@/server/features/revenue-boomers/processingProviders";
import {
  estimateSerpGapCost,
  runSerpGapOptimizer,
} from "@/server/features/revenue-boomers/serpGapService";
import { getOptionalEnvValue } from "@/server/lib/runtime-env";
import type { ToolContext } from "@/server/mcp/context";
import { mcpResponse } from "@/server/mcp/formatters";
import { optionalMetaOutputSchema } from "@/server/mcp/output-schemas";
import {
  directoriesByTier,
  directoriesForIndustry,
  DIRECTORY_SEED,
} from "@/shared/revenue-boomers/directories";
import {
  freePrChannels,
  prChannelsByKind,
  PR_CHANNELS,
} from "@/shared/revenue-boomers/pr-channels";
import { trafficPotential } from "@/shared/revenue-boomers/traffic-potential";

/**
 * Revenue Boomers agency tools for coding agents (Claude Code / n8n / Muse).
 * Agency-wide: no projectId; auth is the existing /mcp API-key/OAuth model.
 * Every paid call is hard-capped in its input schema, and provider
 * not-configured / error states return guidance text instead of throwing.
 */

const fetchFn: FetchLike = (url, init) => fetch(url, init);

async function envFor(...names: string[]): Promise<ProviderEnv> {
  const values = await Promise.all(
    names.map((name) => getOptionalEnvValue(name)),
  );
  return Object.fromEntries(names.map((name, i) => [name, values[i]]));
}

const networkRead = {
  readOnlyHint: true,
  openWorldHint: true,
  destructiveHint: false,
} as const;
const localRead = {
  readOnlyHint: true,
  openWorldHint: false,
  destructiveHint: false,
  idempotentHint: true,
} as const;

function outputSchema(shape: z.ZodRawShape) {
  return z.looseObject({ ...shape, ...optionalMetaOutputSchema });
}

const providerFields = {
  configured: z.boolean(),
  provider: z.string().optional(),
  ok: z.boolean().optional(),
  guidance: z.string().optional(),
  error: z.string().optional(),
};

/**
 * Run a ProviderResult call and map not-configured / error / thrown states to
 * a normal MCP response with guidance, so agents never see a tool exception
 * for a missing key or a provider outage.
 */
async function providerTool<T>(
  label: string,
  run: () => Promise<ProviderResult<T>>,
  onData: (data: T, provider: string) => ReturnType<typeof mcpResponse>,
) {
  let result: ProviderResult<T>;
  try {
    result = await run();
  } catch {
    return mcpResponse({
      text: `${label} failed before returning data. No result was produced; retry later or check agency_provider_status.`,
      structuredContent: {
        configured: true,
        ok: false,
        error: `${label} request failed.`,
      },
    });
  }
  if (!result.configured) {
    return mcpResponse({
      text: `${label} is not configured. ${result.guidance}`,
      structuredContent: {
        configured: false,
        provider: result.provider,
        guidance: result.guidance,
      },
    });
  }
  if (!result.ok) {
    return mcpResponse({
      text: `${label} failed: ${result.error}`,
      structuredContent: {
        configured: true,
        provider: result.provider,
        ok: false,
        error: result.error,
      },
    });
  }
  return onData(result.data, result.provider);
}

const fmt = (value: number | null | undefined, unit = "") =>
  value == null ? "n/a" : `${Math.round(value).toLocaleString("en-US")}${unit}`;

const formatRange = (
  r: { low: number; expected: number; high: number },
  digits = 0,
) =>
  `${r.low.toFixed(digits)} / ${r.expected.toFixed(digits)} / ${r.high.toFixed(digits)} (low / expected / high)`;

const serpGapEstimateLine = (estimate: {
  serpProvider: string;
  serpUsd: number;
  firecrawlCredits: number;
  note: string;
}) =>
  `Estimate: 1 SERP via ${estimate.serpProvider} ($${estimate.serpUsd.toFixed(3)}) + up to ${estimate.firecrawlCredits} Firecrawl credits. ${estimate.note}`;

// ---------------------------------------------------------------------------
// mine_questions — DataForSEO People Also Ask (Serper fallback), hard-capped
// ---------------------------------------------------------------------------

const mineQuestionsInput = {
  seeds: z
    .array(z.string().min(1).max(200))
    .min(1)
    .max(5)
    .describe(
      "Seed keywords to mine questions for. Hard cap: 5 seeds per call.",
    ),
  provider: z.enum(["auto", "dataforseo", "serper"]).default("auto"),
  queue: z.enum(["standard", "live"]).default("standard"),
  peopleAlsoAskClickDepth: z
    .number()
    .int()
    .min(1)
    .max(2)
    .default(1)
    .describe("People Also Ask expansion depth. Hard cap: 2."),
  existingPages: z
    .array(
      z.object({
        url: z.string().min(1),
        title: z.string().optional(),
        h1: z.string().optional(),
        headings: z.array(z.string()).max(20).optional(),
      }),
    )
    .max(50)
    .optional()
    .describe(
      "Existing site pages for the anti-cannibalization check (max 50).",
    ),
} as const;
type MineQuestionsArgs = z.infer<z.ZodObject<typeof mineQuestionsInput>>;

export const mineQuestionsTool = {
  name: "mine_questions",
  config: {
    title: "Mine questions (Revenue Boomers)",
    description:
      "Mine People Also Ask questions for up to 5 seed keywords, clustered into one-article groups with anti-cannibalization checks against existingPages and a markdown content brief per cluster. Paid: DataForSEO costs $0.0006 per seed on the standard queue or $0.002 per seed live, plus $0.00015 per seed per People Also Ask click depth — worst case at the caps (5 seeds, depth 2) is $0.0045 standard / $0.0115 live. Serper fallback spends Serper credits instead. Returns configured:false with guidance when no provider key is set; that costs nothing.",
    inputSchema: mineQuestionsInput,
    outputSchema: outputSchema({
      configured: z.boolean(),
      provider: z.string().optional(),
      ok: z.boolean().optional(),
      error: z.string().optional(),
      reason: z.string().optional(),
      estimatedCostUsd: z.number().optional(),
      questionCount: z.number().optional(),
      clusterCount: z.number().optional(),
      clustersTruncated: z.boolean().optional(),
      clusters: z.array(z.looseObject({})).optional(),
    }),
    annotations: { ...networkRead, idempotentHint: false },
  },
  handler: async (args: MineQuestionsArgs, _context: ToolContext) => {
    let result;
    try {
      result = await mineQuestions({
        seeds: args.seeds,
        provider: args.provider,
        queue: args.queue,
        peopleAlsoAskClickDepth: args.peopleAlsoAskClickDepth,
        existingPages: (args.existingPages ?? []).map((page) => ({
          url: page.url,
          title: page.title,
          h1: page.h1 ?? page.headings?.[0],
        })),
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Question mining failed.";
      return mcpResponse({
        text: `Question mining failed: ${message}`,
        structuredContent: { configured: true, ok: false, error: message },
      });
    }
    if (!result.configured) {
      return mcpResponse({
        text: `Question mining is not configured (${result.provider}): ${result.reason} Estimated cost once configured: $${result.estimatedCostUsd.toFixed(4)} for this request.`,
        structuredContent: {
          configured: false,
          provider: result.provider,
          reason: result.reason,
          estimatedCostUsd: result.estimatedCostUsd,
          clusters: [],
        },
      });
    }
    const clusters = result.clusters.slice(0, 20);
    const lines = [
      `Mined ${result.questionCount} questions via ${result.provider} into ${result.clusters.length} clusters. Estimated cost: $${result.estimatedCostUsd.toFixed(4)}.`,
      ...(result.clusters.length > clusters.length
        ? [`Showing first ${clusters.length} clusters (capped at 20).`]
        : []),
      ...clusters.map(
        (cluster, i) =>
          `${i + 1}. ${cluster.pillar.question} (${cluster.subQuestions.length} sub-questions; cannibalization: ${cluster.cannibalization.status} -> ${cluster.cannibalization.action}${cluster.cannibalization.matchedUrl ? ` ${cluster.cannibalization.matchedUrl}` : ""})`,
      ),
      "Full content briefs are in structuredContent.clusters[].briefMarkdown.",
    ];
    return mcpResponse({
      text: lines.join("\n"),
      structuredContent: {
        configured: true,
        provider: result.provider,
        estimatedCostUsd: result.estimatedCostUsd,
        questionCount: result.questionCount,
        clusterCount: result.clusters.length,
        clustersTruncated: result.clusters.length > clusters.length,
        clusters,
      },
    });
  },
};

// ---------------------------------------------------------------------------
// estimate_traffic_potential — free, pure logic
// ---------------------------------------------------------------------------

const rangeSchema = z.looseObject({
  low: z.number(),
  expected: z.number(),
  high: z.number(),
});
const trafficInput = {
  monthlyVolume: z.number().nonnegative(),
  position: z
    .number()
    .positive()
    .describe("Current or target Google position; fractional values are fine."),
  curve: z.enum(["clean", "blended", "aiOverview", "awr"]).optional(),
  layout: z
    .object({
      adsAbove: z.boolean().optional(),
      aiOverview: z.boolean().optional(),
    })
    .optional(),
  conversionRate: z.number().min(0).max(1).optional(),
  valuePerConversion: z.number().nonnegative().optional(),
} as const;
type TrafficArgs = z.infer<z.ZodObject<typeof trafficInput>>;

export const estimateTrafficPotentialTool = {
  name: "estimate_traffic_potential",
  config: {
    title: "Estimate traffic potential (Revenue Boomers)",
    description:
      "Estimate monthly clicks (and revenue, when conversionRate and valuePerConversion are given) for a keyword at a Google position, as low/expected/high ranges across published CTR studies. Free: pure local logic, no API calls and no credits.",
    inputSchema: trafficInput,
    outputSchema: outputSchema({
      monthlyVolume: z.number(),
      position: z.number(),
      curve: z.string(),
      ctrPercent: rangeSchema,
      clicksPerMonth: rangeSchema,
      revenuePerMonth: rangeSchema.nullable(),
    }),
    annotations: localRead,
  },
  handler: async (args: TrafficArgs, _context: ToolContext) => {
    const result = trafficPotential(args);
    const lines = [
      `Position ${args.position} on ${args.monthlyVolume.toLocaleString("en-US")} monthly searches (${args.curve ?? "blended"} CTR curve):`,
      `CTR %: ${formatRange(result.ctrPercent, 2)}`,
      `Clicks/month: ${formatRange(result.clicksPerMonth)}`,
      ...(result.revenuePerMonth
        ? [`Revenue/month: $${formatRange(result.revenuePerMonth, 2)}`]
        : []),
    ];
    return mcpResponse({
      text: lines.join("\n"),
      structuredContent: {
        monthlyVolume: args.monthlyVolume,
        position: args.position,
        curve: args.curve ?? "blended",
        ...result,
      },
    });
  },
};

// ---------------------------------------------------------------------------
// list_directory_checklist / list_pr_channels — free seed data
// ---------------------------------------------------------------------------

const directoryInput = {
  tier: z
    .union([z.literal(0), z.literal(1), z.literal(2)])
    .optional()
    .describe(
      "0 = every business, 1 = local/industry, 2 = authority/PR profiles.",
    ),
  industry: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Industry tag, e.g. "legal" or "restaurants". Universal entries are always included.',
    ),
} as const;
type DirectoryArgs = z.infer<z.ZodObject<typeof directoryInput>>;

export const listDirectoryChecklistTool = {
  name: "list_directory_checklist",
  config: {
    title: "List directory checklist (Revenue Boomers)",
    description:
      "List the Revenue Boomers master directory checklist (Google Business Profile, Bing Places, industry and authority listings) with claim URLs, optionally filtered by tier and/or industry. Free: local seed data, no API calls and no credits. Claim URLs are starting points for a person to claim by hand; nothing is submitted.",
    inputSchema: directoryInput,
    outputSchema: outputSchema({
      count: z.number(),
      entries: z.array(z.looseObject({})),
    }),
    annotations: localRead,
  },
  handler: async (args: DirectoryArgs, _context: ToolContext) => {
    let entries = args.industry
      ? directoriesForIndustry(args.industry)
      : args.tier !== undefined
        ? directoriesByTier(args.tier)
        : DIRECTORY_SEED;
    if (args.industry && args.tier !== undefined) {
      entries = entries.filter((entry) => entry.tier === args.tier);
    }
    const mapped = entries.map((entry) => ({
      id: entry.id,
      name: entry.name,
      tier: entry.tier,
      category: entry.category,
      claimUrl: entry.claimUrl,
      cost: entry.cost,
      localOnly: entry.localOnly,
    }));
    return mcpResponse({
      text: [
        `${mapped.length} directories${args.tier !== undefined ? ` (tier ${args.tier})` : ""}${args.industry ? ` for industry "${args.industry}"` : ""}:`,
        ...mapped.map(
          (entry) =>
            `- [tier ${entry.tier}] ${entry.name} (${entry.category}, ${entry.cost}${entry.localOnly ? ", local only" : ""}): ${entry.claimUrl}`,
        ),
      ].join("\n"),
      structuredContent: { count: mapped.length, entries: mapped },
    });
  },
};

const prInput = {
  kind: z
    .enum([
      "journalist-requests",
      "podcast-guest",
      "expert-profile",
      "listicle-award",
    ])
    .optional(),
  freeOnly: z
    .boolean()
    .optional()
    .describe(
      "Only channels usable without paying (free or a real free tier).",
    ),
} as const;
type PrArgs = z.infer<z.ZodObject<typeof prInput>>;

export const listPrChannelsTool = {
  name: "list_pr_channels",
  config: {
    title: "List PR channels (Revenue Boomers)",
    description:
      "List Revenue Boomers PR channels — journalist-request services (HARO/Featured, Qwoted, Source of Sources), podcast guest channels, expert profiles, and listicle/award prospecting — with costs and best use, optionally filtered by kind and/or free-only. Free: local seed data, no API calls and no credits. Prices carry a recheck date; verify before quoting to a client.",
    inputSchema: prInput,
    outputSchema: outputSchema({
      count: z.number(),
      channels: z.array(z.looseObject({})),
    }),
    annotations: localRead,
  },
  handler: async (args: PrArgs, _context: ToolContext) => {
    let channels = args.freeOnly ? freePrChannels() : PR_CHANNELS;
    if (args.kind) {
      const byKind = new Set(prChannelsByKind(args.kind).map((c) => c.id));
      channels = channels.filter((channel) => byKind.has(channel.id));
    }
    const mapped = channels.map((channel) => ({
      id: channel.id,
      name: channel.name,
      kind: channel.kind,
      url: channel.url,
      cost: channel.cost,
      priceNote: channel.priceNote,
      bestFor: channel.bestFor,
    }));
    return mcpResponse({
      text: [
        `${mapped.length} PR channels${args.kind ? ` (${args.kind})` : ""}${args.freeOnly ? " (free only)" : ""}:`,
        ...mapped.map(
          (channel) =>
            `- ${channel.name} (${channel.kind}, ${channel.priceNote})${channel.url ? `: ${channel.url}` : " (URL unverified)"} — ${channel.bestFor}`,
        ),
      ].join("\n"),
      structuredContent: { count: mapped.length, channels: mapped },
    });
  },
};

// ---------------------------------------------------------------------------
// firecrawl_scrape / firecrawl_map — 1 Firecrawl credit each
// ---------------------------------------------------------------------------

const firecrawlEnv = () => envFor("FIRECRAWL_API_KEY", "FIRECRAWL_BASE_URL");
const scrapeInput = {
  url: z.string().min(1).describe("Absolute http(s) URL to scrape."),
  onlyMainContent: z.boolean().default(true),
} as const;
type ScrapeArgs = z.infer<z.ZodObject<typeof scrapeInput>>;

export const firecrawlScrapeTool = {
  name: "firecrawl_scrape",
  config: {
    title: "Scrape a page with Firecrawl (Revenue Boomers)",
    description:
      "Scrape one URL to clean markdown plus its links and metadata via Firecrawl, for prospect audits and competitor page reads. Costs 1 Firecrawl credit per call. Markdown is capped at 20,000 characters and links at 100 in the output. Returns configured:false with setup guidance (no credit spent) when FIRECRAWL_API_KEY is not set.",
    inputSchema: scrapeInput,
    outputSchema: outputSchema({
      ...providerFields,
      url: z.string().optional(),
      markdown: z.string().nullable().optional(),
      markdownTruncated: z.boolean().optional(),
      links: z.array(z.string()).optional(),
      linksTruncated: z.boolean().optional(),
      metadata: z.looseObject({}).optional(),
    }),
    annotations: { ...networkRead, idempotentHint: false },
  },
  handler: async (args: ScrapeArgs, _context: ToolContext) =>
    providerTool(
      "Firecrawl scrape",
      async () =>
        scrapeUrlWithFirecrawl(args.url, {
          env: await firecrawlEnv(),
          fetchFn,
          onlyMainContent: args.onlyMainContent,
        }),
      (data, provider) => {
        const markdown = data.markdown?.slice(0, 20_000) ?? null;
        const markdownTruncated = (data.markdown?.length ?? 0) > 20_000;
        const links = data.links.slice(0, 100);
        const linksTruncated = data.links.length > links.length;
        const lines = [
          `Scraped ${data.url} (1 Firecrawl credit). Title: ${data.metadata.title ?? "n/a"}; status: ${data.metadata.statusCode ?? "n/a"}; ${data.links.length} links${linksTruncated ? " (showing first 100)" : ""}.`,
          ...(markdownTruncated
            ? ["Markdown truncated at 20,000 characters."]
            : []),
          "",
          markdown ?? "(no markdown returned)",
        ];
        return mcpResponse({
          text: lines.join("\n"),
          structuredContent: {
            configured: true,
            provider,
            ok: true,
            url: data.url,
            markdown,
            markdownTruncated,
            links,
            linksTruncated,
            metadata: data.metadata,
          },
        });
      },
    ),
};

const mapInput = {
  url: z.string().min(1).describe("Absolute http(s) site URL to map."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(50)
    .describe("Max URLs to return. Hard cap: 100."),
  search: z
    .string()
    .min(1)
    .optional()
    .describe("Only return URLs matching this term."),
} as const;
type MapArgs = z.infer<z.ZodObject<typeof mapInput>>;

export const firecrawlMapTool = {
  name: "firecrawl_map",
  config: {
    title: "Map a site with Firecrawl (Revenue Boomers)",
    description:
      "Discover a site's URLs (up to 100) via Firecrawl without scraping page content — use it to inventory a prospect or competitor site before scraping individual pages. Costs 1 Firecrawl credit per call. Returns configured:false with setup guidance (no credit spent) when FIRECRAWL_API_KEY is not set.",
    inputSchema: mapInput,
    outputSchema: outputSchema({
      ...providerFields,
      count: z.number().optional(),
      links: z.array(z.looseObject({})).optional(),
    }),
    annotations: { ...networkRead, idempotentHint: false },
  },
  handler: async (args: MapArgs, _context: ToolContext) =>
    providerTool(
      "Firecrawl map",
      async () =>
        mapSiteWithFirecrawl(args.url, {
          env: await firecrawlEnv(),
          fetchFn,
          limit: args.limit,
          search: args.search,
        }),
      (links, provider) =>
        mcpResponse({
          text: [
            `Mapped ${links.length} URLs on ${args.url} (1 Firecrawl credit):`,
            ...links.map(
              (link) => `- ${link.url}${link.title ? ` — ${link.title}` : ""}`,
            ),
          ].join("\n"),
          structuredContent: {
            configured: true,
            provider,
            ok: true,
            count: links.length,
            links,
          },
        }),
    ),
};

// ---------------------------------------------------------------------------
// pagespeed_insights / crux_field_data — free Google APIs
// ---------------------------------------------------------------------------

const psiEnv = () => envFor("GOOGLE_PSI_API_KEY");
const pagespeedInput = {
  url: z.string().min(1).describe("Absolute http(s) URL to test."),
  strategy: z.enum(["mobile", "desktop"]).default("mobile"),
} as const;
type PageSpeedArgs = z.infer<z.ZodObject<typeof pagespeedInput>>;

export const pageSpeedInsightsTool = {
  name: "pagespeed_insights",
  config: {
    title: "PageSpeed Insights (Revenue Boomers)",
    description:
      "Run Google PageSpeed Insights (Lighthouse lab scores plus CrUX field data when available) for one URL, mobile or desktop. Free: no credits; an optional GOOGLE_PSI_API_KEY only raises the rate limit.",
    inputSchema: pagespeedInput,
    outputSchema: outputSchema({
      ...providerFields,
      url: z.string().optional(),
      strategy: z.string().optional(),
      keyUsed: z.boolean().optional(),
      scores: z.looseObject({}).optional(),
      lab: z.looseObject({}).optional(),
      field: z.looseObject({}).nullable().optional(),
    }),
    annotations: { ...networkRead, idempotentHint: true },
  },
  handler: async (args: PageSpeedArgs, _context: ToolContext) =>
    providerTool(
      "PageSpeed Insights",
      async () =>
        getPageSpeedInsights(args.url, {
          env: await psiEnv(),
          fetchFn,
          strategy: args.strategy,
        }),
      (data, provider) => {
        const lines = [
          `PageSpeed (${data.strategy}) for ${data.url} — free${data.keyUsed ? ", API key used" : ", no API key"}.`,
          `Scores: performance ${data.scores.performance ?? "n/a"}, accessibility ${data.scores.accessibility ?? "n/a"}, best practices ${data.scores.bestPractices ?? "n/a"}, SEO ${data.scores.seo ?? "n/a"}.`,
          `Lab: LCP ${fmt(data.lab.lcpMs, "ms")}, FCP ${fmt(data.lab.fcpMs, "ms")}, TBT ${fmt(data.lab.tbtMs, "ms")}, CLS ${data.lab.cls ?? "n/a"}, speed index ${fmt(data.lab.speedIndexMs, "ms")}.`,
          data.field
            ? `Field (CrUX, ${data.field.overallCategory ?? "uncategorized"}): LCP p75 ${fmt(data.field.lcpP75Ms, "ms")}, CLS p75 ${data.field.clsP75 ?? "n/a"}, INP p75 ${fmt(data.field.inpP75Ms, "ms")}.`
            : "Field (CrUX): no data for this URL.",
        ];
        return mcpResponse({
          text: lines.join("\n"),
          structuredContent: { configured: true, provider, ok: true, ...data },
        });
      },
    ),
};

const cruxInput = {
  url: z
    .string()
    .min(1)
    .optional()
    .describe("Page URL. Provide exactly one of url or origin."),
  origin: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Site origin, e.g. https://example.com. Provide exactly one of url or origin.",
    ),
  formFactor: z.enum(["PHONE", "DESKTOP", "TABLET"]).optional(),
} as const;
type CruxArgs = z.infer<z.ZodObject<typeof cruxInput>>;

export const cruxFieldDataTool = {
  name: "crux_field_data",
  config: {
    title: "CrUX field data (Revenue Boomers)",
    description:
      "Get Chrome UX Report real-user field metrics (LCP, CLS, INP, FCP, TTFB at p75) for one page URL or a whole origin — exactly one of the two. Free: no credits, but needs GOOGLE_PSI_API_KEY; returns configured:false with guidance when the key is missing.",
    inputSchema: cruxInput,
    outputSchema: outputSchema({
      ...providerFields,
      target: z.string().optional(),
      formFactor: z.string().optional(),
      metrics: z.looseObject({}).optional(),
      collectionPeriod: z.looseObject({}).optional(),
    }),
    annotations: { ...networkRead, idempotentHint: true },
  },
  handler: async (args: CruxArgs, _context: ToolContext) => {
    if (Boolean(args.url) === Boolean(args.origin)) {
      const error = "Provide exactly one of url or origin.";
      return mcpResponse({
        text: `CrUX field data: ${error}`,
        structuredContent: { configured: true, ok: false, error },
      });
    }
    return providerTool(
      "CrUX field data",
      async () =>
        getCruxRecord(
          { url: args.url, origin: args.origin, formFactor: args.formFactor },
          { env: await psiEnv(), fetchFn },
        ),
      (data, provider) =>
        mcpResponse({
          text: [
            `CrUX field data for ${data.target} (${data.formFactor ?? "all form factors"}), collected ${data.collectionPeriod.firstDate ?? "unknown"} to ${data.collectionPeriod.lastDate ?? "unknown"} — free.`,
            `p75: LCP ${fmt(data.metrics.lcpP75Ms, "ms")}, CLS ${data.metrics.clsP75 ?? "n/a"}, INP ${fmt(data.metrics.inpP75Ms, "ms")}, FCP ${fmt(data.metrics.fcpP75Ms, "ms")}, TTFB ${fmt(data.metrics.ttfbP75Ms, "ms")}.`,
          ].join("\n"),
          structuredContent: { configured: true, provider, ok: true, ...data },
        }),
    );
  },
};

// ---------------------------------------------------------------------------
// common_crawl_captures / wayback_captures — free, no key
// ---------------------------------------------------------------------------

const commonCrawlInput = {
  target: z
    .string()
    .min(1)
    .describe(
      "Domain or URL pattern to look up, e.g. example.com or example.com/blog/*.",
    ),
  limit: z.number().int().min(1).max(100).default(25),
  crawlId: z
    .string()
    .min(1)
    .optional()
    .describe("Specific Common Crawl index id; defaults to the latest crawl."),
} as const;
type CommonCrawlArgs = z.infer<z.ZodObject<typeof commonCrawlInput>>;

export const commonCrawlCapturesTool = {
  name: "common_crawl_captures",
  config: {
    title: "Common Crawl captures (Revenue Boomers)",
    description:
      "Look up Common Crawl captures (crawled URL, timestamp, status, mime type) for a domain or URL pattern — useful for site history, old page inventory, and link-prospect archaeology. Free: no key and no credits. Limit is hard-capped at 100 captures.",
    inputSchema: commonCrawlInput,
    outputSchema: outputSchema({
      ...providerFields,
      crawlId: z.string().optional(),
      target: z.string().optional(),
      count: z.number().optional(),
      captures: z.array(z.looseObject({})).optional(),
    }),
    annotations: { ...networkRead, idempotentHint: true },
  },
  handler: async (args: CommonCrawlArgs, _context: ToolContext) =>
    providerTool(
      "Common Crawl captures",
      () =>
        getCommonCrawlCaptures(args.target, {
          fetchFn,
          limit: args.limit,
          crawlId: args.crawlId,
        }),
      (data, provider) =>
        mcpResponse({
          text: [
            `${data.count} Common Crawl captures for ${data.target} (crawl ${data.crawlId}) — free:`,
            ...data.captures.map(
              (capture) =>
                `- ${capture.timestamp} ${capture.status ?? "n/a"} ${capture.mime ?? ""} ${capture.url}`,
            ),
          ].join("\n"),
          structuredContent: { configured: true, provider, ok: true, ...data },
        }),
    ),
};

const waybackInput = {
  target: z
    .string()
    .min(1)
    .describe("URL or domain to look up in the Wayback Machine."),
  limit: z.number().int().min(1).max(100).default(25),
  matchType: z.enum(["exact", "prefix", "host", "domain"]).optional(),
} as const;
type WaybackArgs = z.infer<z.ZodObject<typeof waybackInput>>;

export const waybackCapturesTool = {
  name: "wayback_captures",
  config: {
    title: "Wayback Machine captures (Revenue Boomers)",
    description:
      "List Wayback Machine snapshots (timestamp, original URL, status, mime type, snapshot link) for a URL or domain — useful for checking a site's history, old content, and expired-domain backlinks. Free: no key and no credits. Limit is hard-capped at 100 captures.",
    inputSchema: waybackInput,
    outputSchema: outputSchema({
      ...providerFields,
      target: z.string().optional(),
      count: z.number().optional(),
      captures: z.array(z.looseObject({})).optional(),
    }),
    annotations: { ...networkRead, idempotentHint: true },
  },
  handler: async (args: WaybackArgs, _context: ToolContext) =>
    providerTool(
      "Wayback captures",
      () =>
        getWaybackCaptures(args.target, {
          fetchFn,
          limit: args.limit,
          matchType: args.matchType,
        }),
      (data, provider) =>
        mcpResponse({
          text: [
            `${data.count} Wayback captures for ${data.target} — free:`,
            ...data.captures.map(
              (capture) =>
                `- ${capture.timestamp} ${capture.statusCode ?? "n/a"} ${capture.original} -> ${capture.snapshotUrl}`,
            ),
          ].join("\n"),
          structuredContent: { configured: true, provider, ok: true, ...data },
        }),
    ),
};

// ---------------------------------------------------------------------------
// freellm_text — Cliff's FreeLLMAPI gateway, free tokens, hard-capped
// ---------------------------------------------------------------------------

const freeLlmInput = {
  prompt: z.string().min(1).max(20_000),
  system: z.string().max(4_000).optional(),
  maxTokens: z
    .number()
    .int()
    .min(1)
    .max(2_000)
    .default(512)
    .describe("Max output tokens. Hard cap: 2000."),
} as const;
type FreeLlmArgs = z.infer<z.ZodObject<typeof freeLlmInput>>;

export const freeLlmTextTool = {
  name: "freellm_text",
  config: {
    title: "FreeLLM text task (Revenue Boomers)",
    description:
      "Run a cheap text task through Cliff's FreeLLMAPI gateway (free tokens, no paid credits): summarizing audits, labeling question clusters, drafting content briefs, rewriting snippets. Output is hard-capped at 2000 tokens. Do not use it for facts or research — it has no browsing and can hallucinate; verify anything factual with the data tools. Returns configured:false with guidance when FREELLM_API_KEY / FREELLM_BASE_URL are not set.",
    inputSchema: freeLlmInput,
    outputSchema: outputSchema({
      ...providerFields,
      model: z.string().optional(),
      text: z.string().optional(),
      usage: z.looseObject({}).nullable().optional(),
    }),
    annotations: { ...networkRead, idempotentHint: false },
  },
  handler: async (args: FreeLlmArgs, _context: ToolContext) =>
    providerTool(
      "FreeLLM text",
      async () =>
        freeLlmChat(
          {
            system: args.system,
            prompt: args.prompt,
            maxTokens: args.maxTokens,
          },
          {
            env: await envFor(
              "FREELLM_API_KEY",
              "FREELLM_BASE_URL",
              "FREELLM_MODEL",
            ),
            fetchFn,
          },
        ),
      (data, provider) =>
        mcpResponse({
          text: data.text,
          structuredContent: {
            configured: true,
            provider,
            ok: true,
            model: data.model,
            text: data.text,
            usage: data.usage,
          },
        }),
    ),
};

// ---------------------------------------------------------------------------
// jev_decide / groq_text — optional processing lanes
// ---------------------------------------------------------------------------

const jevInput = {
  state: z
    .record(z.string(), z.unknown())
    .describe(
      "JSON state to decide on, e.g. a prospect, page, or question record.",
    ),
  questions: z
    .record(
      z.string(),
      z.object({
        type: z.string().min(1),
        instructions: z.string().min(1),
        criteria: z.array(z.string()).max(10).optional(),
      }),
    )
    .refine((questions) => Object.keys(questions).length >= 1, {
      message: "Provide at least one question.",
    })
    .refine((questions) => Object.keys(questions).length <= 20, {
      message: "Hard cap: 20 questions per call.",
    })
    .describe("Named scoring/classification questions. Hard cap: 20 per call."),
  model: z.string().min(1).optional(),
} as const;
type JevArgs = z.infer<z.ZodObject<typeof jevInput>>;

export const jevDecideTool = {
  name: "jev_decide",
  config: {
    title: "Jev decide (Revenue Boomers)",
    description:
      "Run TypeSafe Jev scoring/classification decisions over a JSON state record — score or classify prospects, pages, and questions at scale with named questions (max 20 per call). Cheap: $0.042 per 1M input tokens, output tokens free. Returns configured:false with guidance when JEV_API_KEY is not set.",
    inputSchema: jevInput,
    outputSchema: outputSchema({
      ...providerFields,
      model: z.string().optional(),
      answers: z.unknown().optional(),
    }),
    annotations: { ...networkRead, idempotentHint: false },
  },
  handler: async (args: JevArgs, _context: ToolContext) =>
    providerTool(
      "Jev decide",
      async () =>
        jevDecide(
          { state: args.state, questions: args.questions, model: args.model },
          { env: await envFor("JEV_API_KEY", "JEV_MODEL"), fetchFn },
        ),
      (data, provider) =>
        mcpResponse({
          text: `Jev decision via ${data.model}:\n${JSON.stringify(data.answers, null, 2).slice(0, 8_000)}`,
          structuredContent: {
            configured: true,
            provider,
            ok: true,
            model: data.model,
            answers: data.answers,
          },
        }),
    ),
};

const groqInput = {
  prompt: z.string().min(1).max(20_000),
  system: z.string().max(4_000).optional(),
  maxTokens: z
    .number()
    .int()
    .min(1)
    .max(2_000)
    .default(512)
    .describe("Max output tokens. Hard cap: 2000."),
  model: z.string().min(1).optional(),
} as const;
type GroqArgs = z.infer<z.ZodObject<typeof groqInput>>;

export const groqTextTool = {
  name: "groq_text",
  config: {
    title: "Groq text task (Revenue Boomers)",
    description:
      "Fast LLM inference via Groq for text tasks (summaries, labels, brief drafts), output hard-capped at 2000 tokens. Optional upgrade lane: freellm_text is the default free lane — prefer it unless Groq's speed or a specific model matters. Lanes: freellm_text (default free), groq_text (speed), jev_decide (scoring), ergo_text (big-context), openrouter_shared_text (Claude + other/free models). Returns configured:false with guidance when GROQ_API_KEY is not set.",
    inputSchema: groqInput,
    outputSchema: outputSchema({
      ...providerFields,
      model: z.string().optional(),
      text: z.string().optional(),
      usage: z.looseObject({}).nullable().optional(),
    }),
    annotations: { ...networkRead, idempotentHint: false },
  },
  handler: async (args: GroqArgs, _context: ToolContext) =>
    providerTool(
      "Groq text",
      async () =>
        groqChat(
          {
            system: args.system,
            prompt: args.prompt,
            maxTokens: args.maxTokens,
            model: args.model,
          },
          {
            env: await envFor("GROQ_API_KEY", "GROQ_MODEL", "GROQ_BASE_URL"),
            fetchFn,
          },
        ),
      (data, provider) =>
        mcpResponse({
          text: data.text,
          structuredContent: {
            configured: true,
            provider,
            ok: true,
            model: data.model,
            text: data.text,
            usage: data.usage,
          },
        }),
    ),
};

// ---------------------------------------------------------------------------
// ergo_text / openrouter_shared_text — separate OpenRouter keys, hard caps
// ---------------------------------------------------------------------------

const ergoInput = {
  prompt: z.string().min(1).max(100_000),
  system: z.string().max(4_000).optional(),
  maxTokens: z
    .number()
    .int()
    .min(1)
    .max(4_000)
    .default(512)
    .describe("Max output tokens. Hard cap: 4000 (Ergo lane)."),
  model: z.string().min(1).optional(),
} as const;
type ErgoArgs = z.infer<z.ZodObject<typeof ergoInput>>;

export const ergoTextTool = {
  name: "ergo_text",
  config: {
    title: "Ergo text task (Revenue Boomers)",
    description:
      "Amazon Ergo via OpenRouter (model amazon/ergo-1.0) on the Ergo-only OPENROUTER_API_KEY — big-context lane, prompt up to 100k chars, output hard-capped at 4000 tokens. Paid OpenRouter usage; freellm_text is the default free lane. Returns configured:false with guidance when the Ergo key is not set.",
    inputSchema: ergoInput,
    outputSchema: outputSchema({
      ...providerFields,
      lane: z.string().optional(),
      model: z.string().optional(),
      text: z.string().optional(),
      usage: z.looseObject({}).nullable().optional(),
    }),
    annotations: { ...networkRead, idempotentHint: false },
  },
  handler: async (args: ErgoArgs, _context: ToolContext) =>
    providerTool(
      "Ergo text",
      async () =>
        openRouterLaneChat(
          "ergo",
          {
            system: args.system,
            prompt: args.prompt,
            maxTokens: args.maxTokens,
            model: args.model,
          },
          {
            env: await envFor(
              "OPENROUTER_API_KEY",
              "OPENROUTER_MODEL",
              "OPENROUTER_BASE_URL",
            ),
            fetchFn,
          },
        ),
      (data, provider) =>
        mcpResponse({
          text: data.text,
          structuredContent: {
            configured: true,
            provider,
            ok: true,
            lane: data.lane,
            model: data.model,
            text: data.text,
            usage: data.usage,
          },
        }),
    ),
};

const sharedInput = {
  prompt: z.string().min(1).max(50_000),
  system: z.string().max(4_000).optional(),
  maxTokens: z
    .number()
    .int()
    .min(1)
    .max(2_000)
    .default(512)
    .describe("Max output tokens. Hard cap: 2000 (shared lane)."),
  model: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Any OpenRouter model slug (Claude or other/free). Default: OPENROUTER_SHARED_MODEL or ~anthropic/claude-sonnet-latest.",
    ),
} as const;
type SharedArgs = z.infer<z.ZodObject<typeof sharedInput>>;

export const openRouterSharedTextTool = {
  name: "openrouter_shared_text",
  config: {
    title: "OpenRouter shared text task (Revenue Boomers)",
    description:
      "Claude plus every other/free OpenRouter model on the shared OPENROUTER_SHARED_API_KEY (separate from the Ergo-only key) — quality lane, model selectable per call, output hard-capped at 2000 tokens. Paid OpenRouter usage except :free models; freellm_text is the default free lane. Returns configured:false with guidance when the shared key is not set.",
    inputSchema: sharedInput,
    outputSchema: outputSchema({
      ...providerFields,
      lane: z.string().optional(),
      model: z.string().optional(),
      text: z.string().optional(),
      usage: z.looseObject({}).nullable().optional(),
    }),
    annotations: { ...networkRead, idempotentHint: false },
  },
  handler: async (args: SharedArgs, _context: ToolContext) =>
    providerTool(
      "OpenRouter shared text",
      async () =>
        openRouterLaneChat(
          "shared",
          {
            system: args.system,
            prompt: args.prompt,
            maxTokens: args.maxTokens,
            model: args.model,
          },
          {
            env: await envFor(
              "OPENROUTER_SHARED_API_KEY",
              "OPENROUTER_SHARED_MODEL",
              "OPENROUTER_BASE_URL",
            ),
            fetchFn,
          },
        ),
      (data, provider) =>
        mcpResponse({
          text: data.text,
          structuredContent: {
            configured: true,
            provider,
            ok: true,
            lane: data.lane,
            model: data.model,
            text: data.text,
            usage: data.usage,
          },
        }),
    ),
};

// ---------------------------------------------------------------------------
// serp_content_gap — 1 SERP + up to 11 Firecrawl credits, hard-capped
// ---------------------------------------------------------------------------

const serpGapInput = {
  keyword: z.string().min(1).max(200),
  ourUrl: z
    .string()
    .min(1)
    .describe("Our page's absolute http(s) URL to compare against the top 10."),
  maxPages: z
    .number()
    .int()
    .min(1)
    .max(10)
    .default(10)
    .describe("Competitor pages to scrape. Hard cap: 10."),
  provider: z.enum(["auto", "dataforseo", "serper"]).default("auto"),
  consensusThreshold: z
    .number()
    .int()
    .min(1)
    .max(10)
    .optional()
    .describe(
      "How many competitor pages must share a topic for it to count as consensus.",
    ),
  useLlm: z
    .boolean()
    .default(true)
    .describe("Add an LLM synthesis pass on the selected lane."),
  lane: z
    .enum(["freellm", "groq", "ergo", "shared"])
    .default("freellm")
    .describe(
      "Synthesis lane: freellm (default, free), groq (speed), ergo (big-context, Ergo-only OpenRouter key), shared (Claude + other/free models, shared OpenRouter key).",
    ),
} as const;
type SerpGapArgs = z.infer<z.ZodObject<typeof serpGapInput>>;

export const serpContentGapTool = {
  name: "serp_content_gap",
  config: {
    title: "SERP content gap optimizer (Revenue Boomers)",
    description:
      "Compare our page against the live Google top 10 for a keyword: fetch the SERP, scrape the ranking competitor pages plus our page, and diff our content against the competitor consensus into a markdown optimization brief. Cost, hard-capped: 1 SERP lookup (DataForSEO live $0.002, or 1 Serper credit) + up to 11 Firecrawl credits (10 competitors + our page, 1 credit each; fewer with a lower maxPages). FreeLLM synthesis is free when configured. Returns configured:false with the reason and cost estimate when a needed key is missing.",
    inputSchema: serpGapInput,
    outputSchema: outputSchema({
      configured: z.boolean(),
      ok: z.boolean().optional(),
      error: z.string().optional(),
      reason: z.string().optional(),
      serpProvider: z.string().optional(),
      estimate: z.looseObject({}),
      serpUrls: z.array(z.string()),
      scrapedPages: z.number().optional(),
      failedUrls: z.array(z.string()).optional(),
      analysis: z.looseObject({}).optional(),
      briefMarkdown: z.string().optional(),
      llmSynthesis: z.string().nullable().optional(),
    }),
    annotations: { ...networkRead, idempotentHint: false },
  },
  handler: async (args: SerpGapArgs, _context: ToolContext) => {
    let result;
    try {
      result = await runSerpGapOptimizer({
        keyword: args.keyword,
        ourUrl: args.ourUrl,
        maxPages: args.maxPages,
        provider: args.provider,
        consensusThreshold: args.consensusThreshold,
        useLlm: args.useLlm,
        lane: args.lane,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "SERP content gap run failed.";
      const estimate = estimateSerpGapCost({
        maxPages: args.maxPages,
        provider: args.provider === "serper" ? "serper" : "dataforseo",
      });
      return mcpResponse({
        text: `${serpGapEstimateLine(estimate)}\nSERP content gap failed: ${message}`,
        structuredContent: {
          configured: true,
          ok: false,
          error: message,
          estimate,
          serpUrls: [],
        },
      });
    }
    if (!result.configured) {
      return mcpResponse({
        text: [
          serpGapEstimateLine(result.estimate),
          `SERP content gap is not configured: ${result.reason}`,
          ...(result.serpUrls.length > 0
            ? [
                "SERP URLs already fetched:",
                ...result.serpUrls.map((url) => `- ${url}`),
              ]
            : []),
        ].join("\n"),
        structuredContent: {
          configured: false,
          reason: result.reason,
          estimate: result.estimate,
          serpUrls: result.serpUrls,
        },
      });
    }
    return mcpResponse({
      text: [
        serpGapEstimateLine(result.estimate),
        "",
        result.briefMarkdown,
        ...(result.llmSynthesis
          ? ["", "## FreeLLM synthesis", "", result.llmSynthesis]
          : []),
      ].join("\n"),
      structuredContent: {
        configured: true,
        serpProvider: result.serpProvider,
        estimate: result.estimate,
        serpUrls: result.serpUrls,
        scrapedPages: result.scrapedPages,
        failedUrls: result.failedUrls,
        analysis: result.analysis,
        briefMarkdown: result.briefMarkdown,
        llmSynthesis: result.llmSynthesis,
      },
    });
  },
};

// ---------------------------------------------------------------------------
// agency_provider_status — free, env presence only (never key values)
// ---------------------------------------------------------------------------

export const agencyProviderStatusTool = {
  name: "agency_provider_status",
  config: {
    title: "Agency provider status (Revenue Boomers)",
    description:
      "Show which Revenue Boomers agency providers are configured (DataForSEO, Serper, Firecrawl, Google PageSpeed/CrUX, FreeLLM, Jev, Groq, OpenRouter, and the key-free Common Crawl / Wayback lookups) so an agent can pick a working tool before spending credits. Free: reads env presence only, never returns key values, no API calls.",
    inputSchema: {} as Record<string, never>,
    outputSchema: outputSchema({
      dataForSeo: z.boolean().optional(),
      serper: z.boolean().optional(),
      openPageRank: z.boolean().optional(),
      bingWebmaster: z.boolean().optional(),
      keywordsEverywhere: z.boolean().optional(),
      firecrawl: z.boolean().optional(),
      googlePsi: z.boolean().optional(),
      commonCrawl: z.boolean().optional(),
      wayback: z.boolean().optional(),
      freellm: z.boolean().optional(),
      jev: z.boolean().optional(),
      groq: z.boolean().optional(),
      openRouter: z.boolean().optional(),
      openRouterShared: z.boolean().optional(),
      freeApis: z.string(),
    }),
    annotations: localRead,
  },
  handler: async (_args: Record<string, never>, _context: ToolContext) => {
    const status = await getAgencyProviderStatus();
    const freeApis =
      "Free APIs: pagespeed_insights works without a key (GOOGLE_PSI_API_KEY raises quota and is required for crux_field_data); common_crawl_captures and wayback_captures need no key at all; freellm_text uses Cliff's free-token FreeLLMAPI gateway; jev_decide ($0.042/1M input tokens, output free) and groq_text are optional processing lanes.";
    const lines = [
      "Agency provider status (configured = key present; values never shown):",
      ...Object.entries(status).map(
        ([name, configured]) =>
          `- ${name}: ${configured ? "configured" : "not configured"}`,
      ),
      freeApis,
    ];
    return mcpResponse({
      text: lines.join("\n"),
      structuredContent: { ...status, freeApis },
    });
  },
};
