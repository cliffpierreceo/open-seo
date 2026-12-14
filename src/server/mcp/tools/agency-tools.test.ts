import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  cruxFieldDataTool,
  estimateTrafficPotentialTool,
  firecrawlScrapeTool,
  listDirectoryChecklistTool,
  listPrChannelsTool,
  mineQuestionsTool,
} from "./agency-tools";
import { makeToolContext, textContent } from "./tool-test-support";

const context = makeToolContext();

describe("agency tools", () => {
  it("estimate_traffic_potential returns low/expected/high ranges", async () => {
    const result = await estimateTrafficPotentialTool.handler(
      {
        monthlyVolume: 10_000,
        position: 3,
        conversionRate: 0.02,
        valuePerConversion: 500,
      },
      context,
    );
    const { ctrPercent, clicksPerMonth, revenuePerMonth } =
      result.structuredContent;
    expect(ctrPercent.low).toBeLessThanOrEqual(ctrPercent.expected);
    expect(ctrPercent.expected).toBeLessThanOrEqual(ctrPercent.high);
    // Blended curve at position 3 is 11% CTR -> ~1,100 clicks on 10k volume.
    expect(clicksPerMonth.expected).toBeCloseTo(1_100, 0);
    expect(revenuePerMonth?.expected).toBeCloseTo(11_000, 0);
    expect(textContent(result)).toContain("Clicks/month");
  });

  it("list_directory_checklist filters by tier", async () => {
    const all = await listDirectoryChecklistTool.handler({}, context);
    const tier0 = await listDirectoryChecklistTool.handler(
      { tier: 0 },
      context,
    );
    expect(tier0.structuredContent.count).toBeGreaterThan(0);
    expect(tier0.structuredContent.count).toBeLessThan(
      all.structuredContent.count,
    );
    expect(
      tier0.structuredContent.entries.every((entry) => entry.tier === 0),
    ).toBe(true);
    expect(
      tier0.structuredContent.entries.some(
        (entry) => entry.id === "google-business-profile",
      ),
    ).toBe(true);
  });

  it("list_pr_channels freeOnly drops paid channels", async () => {
    const all = await listPrChannelsTool.handler({}, context);
    const free = await listPrChannelsTool.handler({ freeOnly: true }, context);
    expect(free.structuredContent.count).toBeGreaterThan(0);
    expect(free.structuredContent.count).toBeLessThanOrEqual(
      all.structuredContent.count,
    );
    expect(
      free.structuredContent.channels.every(
        (channel) => channel.cost !== "paid",
      ),
    ).toBe(true);
  });

  it("mine_questions input schema hard-caps seeds and click depth", () => {
    const schema = z.object(mineQuestionsTool.config.inputSchema);
    const base = {
      provider: "auto",
      queue: "standard",
      peopleAlsoAskClickDepth: 1,
    };
    expect(schema.safeParse({ ...base, seeds: ["seo cost"] }).success).toBe(
      true,
    );
    expect(
      schema.safeParse({
        ...base,
        seeds: ["a", "b", "c", "d", "e", "f"],
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        ...base,
        seeds: ["seo cost"],
        peopleAlsoAskClickDepth: 3,
      }).success,
    ).toBe(false);
  });

  it("firecrawl_scrape returns guidance instead of throwing when unconfigured", async () => {
    // No network: without FIRECRAWL_API_KEY the provider short-circuits. If a
    // key is present in the test env we only assert the response shape, since
    // the scrape itself would hit the network.
    if (process.env.FIRECRAWL_API_KEY) {
      expect(firecrawlScrapeTool.name).toBe("firecrawl_scrape");
      return;
    }
    const result = await firecrawlScrapeTool.handler(
      { url: "https://example.com", onlyMainContent: true },
      context,
    );
    expect(result.structuredContent).toMatchObject({ configured: false });
    expect(textContent(result)).toContain("not configured");
    expect(textContent(result)).toContain("FIRECRAWL_API_KEY");
  });

  it("crux_field_data rejects url+origin together without a network call", async () => {
    const result = await cruxFieldDataTool.handler(
      { url: "https://example.com/page", origin: "https://example.com" },
      context,
    );
    expect(result.structuredContent).toMatchObject({
      ok: false,
      error: "Provide exactly one of url or origin.",
    });
  });
});
