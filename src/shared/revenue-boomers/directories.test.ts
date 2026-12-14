import { describe, expect, it } from "vitest";
import {
  checkNapConsistency,
  compareNap,
  directoriesByTier,
  directoriesForIndustry,
  DIRECTORY_SEED,
  normalizeBusinessName,
  normalizePhone,
  normalizePostalCode,
  normalizeRegion,
  normalizeStreetAddress,
  summarizeClaims,
  type NapRecord,
} from "./directories";

describe("directory seed data", () => {
  it("has unique ids and well-formed claim URLs", () => {
    expect(new Set(DIRECTORY_SEED.map((d) => d.id)).size).toBe(
      DIRECTORY_SEED.length,
    );
    for (const entry of DIRECTORY_SEED) {
      expect(entry.claimUrl.startsWith("https://")).toBe(true);
      expect(entry.industries.length).toBeGreaterThan(0);
      expect([0, 1, 2]).toContain(entry.tier);
    }
  });

  it("tier 0 covers the core maps, social and review profiles", () => {
    const tier0 = directoriesByTier(0).map((d) => d.id);
    for (const id of [
      "google-business-profile",
      "bing-places",
      "apple-business",
      "yelp",
      "facebook",
      "instagram",
      "linkedin",
      "x",
      "youtube",
      "tiktok",
      "pinterest",
      "crunchbase",
      "bbb",
      "trustpilot",
      "foursquare",
      "mapquest",
    ]) {
      expect(tier0).toContain(id);
    }
  });

  it("filters by industry and local presence", () => {
    const legal = directoriesForIndustry("legal").map((d) => d.id);
    expect(legal).toContain("avvo");
    expect(legal).toContain("google-business-profile");
    expect(legal).not.toContain("angi");

    const remoteSaas = directoriesForIndustry("saas", { local: false });
    expect(remoteSaas.map((d) => d.id)).toContain("product-hunt");
    expect(remoteSaas.every((d) => !d.localOnly)).toBe(true);
  });
});

describe("summarizeClaims", () => {
  it("counts unclaimed directories as not-started", () => {
    const summary = summarizeClaims([
      { directoryId: "google-business-profile", status: "verified" },
      { directoryId: "yelp", status: "claimed" },
      { directoryId: "angi", status: "not-applicable" },
    ]);
    expect(summary.counts.verified).toBe(1);
    expect(summary.counts.claimed).toBe(1);
    expect(summary.counts["not-started"]).toBe(DIRECTORY_SEED.length - 3);
    expect(summary.completionPercent).toBe(
      Math.round((2 / (DIRECTORY_SEED.length - 1)) * 100),
    );
  });
});

describe("NAP normalization", () => {
  it("normalizes business names across legal suffixes and punctuation", () => {
    expect(normalizeBusinessName("Revenue Boomers, LLC")).toBe(
      normalizeBusinessName("Revenue Boomers"),
    );
    expect(normalizeBusinessName("Smith & Sons Inc.")).toBe(
      normalizeBusinessName("Smith and Sons"),
    );
    expect(normalizeBusinessName("The Coffee Shop")).toBe("coffee shop");
  });

  it("normalizes street suffixes, directionals and suites", () => {
    expect(normalizeStreetAddress("123 Main St., Ste 200")).toBe(
      normalizeStreetAddress("123 Main Street Suite 200"),
    );
    expect(normalizeStreetAddress("45 W. Flamingo Rd #12")).toBe(
      normalizeStreetAddress("45 West Flamingo Road Suite 12"),
    );
    expect(normalizeStreetAddress("123 Main Street")).not.toBe(
      normalizeStreetAddress("123 Main Street Suite 200"),
    );
  });

  it("normalizes phone, region and postal code formats", () => {
    expect(normalizePhone("+1 (702) 555-0100")).toBe("7025550100");
    expect(normalizePhone("702.555.0100")).toBe("7025550100");
    expect(normalizeRegion("NV")).toBe(normalizeRegion("Nevada"));
    expect(normalizePostalCode("89101-1234")).toBe("89101");
  });
});

describe("compareNap", () => {
  const master: NapRecord = {
    name: "Revenue Boomers",
    streetAddress: "123 Main Street Suite 200",
    city: "Las Vegas",
    region: "NV",
    postalCode: "89101",
    phone: "(702) 555-0100",
  };

  it("scores an identical listing 100 with no mismatches", () => {
    const result = compareNap(master, {
      sourceId: "google-business-profile",
      ...master,
    });
    expect(result.score).toBe(100);
    expect(result.mismatches).toEqual([]);
    expect(result.sourceName).toBe("Google Business Profile");
  });

  it("classifies St. vs Street and phone formats as formatting only", () => {
    const result = compareNap(master, {
      sourceId: "yelp",
      name: "Revenue Boomers LLC",
      streetAddress: "123 Main St. Ste 200",
      city: "Las Vegas",
      region: "Nevada",
      postalCode: "89101-9999",
      phone: "+1 702-555-0100",
    });
    expect(result.mismatches.length).toBeGreaterThan(0);
    expect(result.mismatches.every((m) => m.kind === "formatting")).toBe(true);
    expect(result.score).toBeGreaterThan(90);
  });

  it("classifies a wrong phone and missing address as real problems", () => {
    const result = compareNap(master, {
      sourceId: "bing-places",
      name: "Revenue Boomers",
      city: "Las Vegas",
      region: "NV",
      postalCode: "89101",
      phone: "(702) 555-0199",
    });
    const byField = Object.fromEntries(
      result.mismatches.map((m) => [m.field, m.kind]),
    );
    expect(byField.phone).toBe("different");
    expect(byField.streetAddress).toBe("missing");
    expect(result.score).toBe(50);
  });
});

describe("checkNapConsistency", () => {
  const master: NapRecord = {
    name: "Revenue Boomers",
    streetAddress: "123 Main Street",
    city: "Las Vegas",
    region: "NV",
    postalCode: "89101",
    phone: "7025550100",
  };

  it("prioritizes fixes website > GBP > Apple > Bing > Yelp", () => {
    const wrongPhone = { ...master, phone: "7025550199" };
    const report = checkNapConsistency(master, [
      { sourceId: "yelp", ...wrongPhone },
      { sourceId: "bing-places", ...wrongPhone },
      { sourceId: "website", ...wrongPhone },
      { sourceId: "apple-business", ...master },
      { sourceId: "google-business-profile", ...wrongPhone },
    ]);
    expect(report.results.map((r) => r.sourceId)).toEqual([
      "website",
      "google-business-profile",
      "apple-business",
      "bing-places",
      "yelp",
    ]);
    expect(report.fixList.map((f) => f.sourceId)).toEqual([
      "website",
      "google-business-profile",
      "bing-places",
      "yelp",
    ]);
    expect(report.fixList[0].action).toContain("7025550100");
    // Apple is perfect but the high-priority sources drag the average down.
    expect(report.overallScore).toBeLessThan(90);
    expect(report.overallScore).toBeGreaterThan(70);
  });

  it("returns 100 with no listings and ignores formatting in the fix list", () => {
    expect(checkNapConsistency(master, []).overallScore).toBe(100);
    const report = checkNapConsistency(master, [
      {
        sourceId: "yelp",
        ...master,
        streetAddress: "123 Main St.",
        phone: "(702) 555-0100",
      },
    ]);
    expect(report.fixList).toEqual([]);
    expect(report.overallScore).toBeGreaterThanOrEqual(95);
  });
});
