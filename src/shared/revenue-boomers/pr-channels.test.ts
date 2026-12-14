import { describe, expect, it } from "vitest";
import {
  freePrChannels,
  journalistsForBeat,
  listicleProspectingQueries,
  pitchesDueForFollowUp,
  prChannelsByKind,
  prChannelsNeedingRecheck,
  PR_CHANNELS,
  summarizePrPitches,
  type JournalistContact,
  type PrPitch,
} from "./pr-channels";

describe("PR channel seed data", () => {
  it("has unique ids, date-stamped prices and recheck dates", () => {
    expect(new Set(PR_CHANNELS.map((c) => c.id)).size).toBe(PR_CHANNELS.length);
    for (const channel of PR_CHANNELS) {
      expect(channel.priceAsOf).toMatch(/^\d{4}-\d{2}$/);
      expect(channel.recheckBy).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(channel.priceNote.length).toBeGreaterThan(0);
      if (channel.url) expect(channel.url.startsWith("https://")).toBe(true);
    }
  });

  it("records the researched cadences, limits and prices", () => {
    const byId = Object.fromEntries(PR_CHANNELS.map((c) => [c.id, c]));
    expect(byId["haro-featured"].cadence).toContain("3 digests/day");
    expect(byId["haro-featured"].cost).toBe("free");
    expect(byId["source-of-sources"].cadence).toContain("3");
    expect(byId["qwoted"].limitNote).toContain("2 pitches/month");
    expect(byId["matchmaker-fm"].priceNote).toContain("$15/mo");
    expect(byId["podmatch"].priceNote).toContain("$32/mo");
    expect(byId["podcastguests"].cost).not.toBe("paid");
  });

  it("filters free channels and by kind", () => {
    const free = freePrChannels().map((c) => c.id);
    expect(free).toContain("haro-featured");
    expect(free).not.toContain("podmatch");
    expect(prChannelsByKind("podcast-guest").map((c) => c.id)).toEqual([
      "podcastguests",
      "matchmaker-fm",
      "podmatch",
    ]);
  });

  it("flags channels past their recheck date", () => {
    expect(prChannelsNeedingRecheck("2026-12-14")).toEqual([]);
    expect(prChannelsNeedingRecheck("2027-04-01").length).toBe(
      PR_CHANNELS.length,
    );
  });
});

describe("listicleProspectingQueries", () => {
  it("generates best/top/award queries with location and year", () => {
    const queries = listicleProspectingQueries("SEO agencies", {
      location: "Las Vegas",
      year: 2027,
    });
    expect(queries).toContain("best SEO agencies");
    expect(queries).toContain("best SEO agencies in Las Vegas");
    expect(queries).toContain("SEO agencies awards 2027");
    expect(new Set(queries).size).toBe(queries.length);
  });

  it("returns nothing for an empty category", () => {
    expect(listicleProspectingQueries(" ")).toEqual([]);
  });
});

describe("journalist database helpers", () => {
  const contacts: JournalistContact[] = [
    {
      id: "1",
      name: "Reporter One",
      outlet: "Local Paper",
      beat: "small business",
      source: "byline",
      lastPitchedAt: "2026-12-01",
    },
    {
      id: "2",
      name: "Reporter Two",
      outlet: "Business Weekly",
      beat: "small business and startups",
      source: "masthead",
    },
    {
      id: "3",
      name: "Reporter Three",
      outlet: "Sports Daily",
      beat: "sports",
      source: "byline",
    },
  ];

  it("matches beat/outlet keywords, never-pitched first", () => {
    const matches = journalistsForBeat(contacts, "small business");
    expect(matches.map((c) => c.id)).toEqual(["2", "1"]);
    expect(journalistsForBeat(contacts, "")).toEqual([]);
  });
});

describe("pitch tracker", () => {
  const pitches: PrPitch[] = [
    { id: "a", topic: "Quote", stage: "pitched", followUpDueAt: "2026-12-10" },
    {
      id: "b",
      topic: "Quote",
      stage: "follow-up",
      followUpDueAt: "2026-12-20",
    },
    {
      id: "c",
      topic: "Quote",
      stage: "published",
      followUpDueAt: "2026-12-01",
    },
    { id: "d", topic: "Quote", stage: "idea" },
  ];

  it("summarizes stages including empty ones", () => {
    const counts = summarizePrPitches(pitches);
    expect(counts.pitched).toBe(1);
    expect(counts.published).toBe(1);
    expect(counts.declined).toBe(0);
  });

  it("lists only open pitches whose follow-up is due", () => {
    expect(
      pitchesDueForFollowUp(pitches, "2026-12-14").map((p) => p.id),
    ).toEqual(["a"]);
    expect(
      pitchesDueForFollowUp(pitches, "2026-12-21").map((p) => p.id),
    ).toEqual(["a", "b"]);
  });
});
