/* eslint-disable max-lines -- Revenue Boomers agency module: seed data + NAP logic colocated to keep the fork surface isolated. */
import { sort } from "remeda";
/**
 * Master directory seed database + NAP consistency checker (Revenue Boomers).
 *
 * Pure, client-safe data and logic only. Nothing here submits a listing:
 * claim URLs are starting points for a person to claim/verify a profile by
 * hand, and the NAP checker compares records the caller already collected.
 */

export type DirectoryTier = 0 | 1 | 2;

export type DirectoryCategory =
  | "maps-and-search"
  | "social"
  | "reviews"
  | "business-data"
  | "local-marketplace"
  | "industry"
  | "authority-content"
  | "pr"
  | "podcast";

export type DirectoryCost = "free" | "paid" | "varies";

export type DirectoryEntry = {
  id: string;
  name: string;
  /** 0 = every business, 1 = local/industry, 2 = authority/PR profiles. */
  tier: DirectoryTier;
  category: DirectoryCategory;
  /** Claim or homepage URL to start from; verify it lands where expected. */
  claimUrl: string;
  cost: DirectoryCost;
  /** Industry tags this applies to; "all" means every business. */
  industries: string[];
  /** True when only businesses with a physical/local presence qualify. */
  localOnly: boolean;
  notes?: string;
};

const ALL = ["all"];

/**
 * The "every business should be on these" seed list. Tier 0 first, then
 * local/industry listings, then authority profiles that support PR and
 * entity signals. Costs are the listing itself, not ads/leads upsells.
 */
export const DIRECTORY_SEED: DirectoryEntry[] = [
  // Tier 0 — core presence for every business.
  {
    id: "google-business-profile",
    name: "Google Business Profile",
    tier: 0,
    category: "maps-and-search",
    claimUrl: "https://www.google.com/business/",
    cost: "free",
    industries: ALL,
    localOnly: true,
    notes:
      "The single most important local listing; service-area businesses qualify without a storefront.",
  },
  {
    id: "bing-places",
    name: "Bing Places",
    tier: 0,
    category: "maps-and-search",
    claimUrl: "https://www.bingplaces.com/",
    cost: "free",
    industries: ALL,
    localOnly: true,
    notes:
      "Feeds Bing, Copilot and DuckDuckGo local results; can import from Google Business Profile.",
  },
  {
    id: "apple-business",
    name: "Apple Business (Apple Maps)",
    tier: 0,
    category: "maps-and-search",
    claimUrl: "https://business.apple.com/",
    cost: "free",
    industries: ALL,
    localOnly: true,
    notes: "Controls the Apple Maps place card on every iPhone.",
  },
  {
    id: "yelp",
    name: "Yelp",
    tier: 0,
    category: "reviews",
    claimUrl: "https://biz.yelp.com/",
    cost: "varies",
    industries: ALL,
    localOnly: true,
    notes:
      "Claiming is free; ads are the upsell. Data also syndicates to Apple Maps and others.",
  },
  {
    id: "facebook",
    name: "Facebook Page",
    tier: 0,
    category: "social",
    claimUrl: "https://www.facebook.com/",
    cost: "free",
    industries: ALL,
    localOnly: false,
  },
  {
    id: "instagram",
    name: "Instagram",
    tier: 0,
    category: "social",
    claimUrl: "https://www.instagram.com/",
    cost: "free",
    industries: ALL,
    localOnly: false,
  },
  {
    id: "linkedin",
    name: "LinkedIn Company Page",
    tier: 0,
    category: "social",
    claimUrl: "https://www.linkedin.com/",
    cost: "free",
    industries: ALL,
    localOnly: false,
  },
  {
    id: "x",
    name: "X (Twitter)",
    tier: 0,
    category: "social",
    claimUrl: "https://x.com/",
    cost: "varies",
    industries: ALL,
    localOnly: false,
    notes: "Basic profile free; verification is paid.",
  },
  {
    id: "youtube",
    name: "YouTube",
    tier: 0,
    category: "social",
    claimUrl: "https://www.youtube.com/",
    cost: "free",
    industries: ALL,
    localOnly: false,
  },
  {
    id: "tiktok",
    name: "TikTok",
    tier: 0,
    category: "social",
    claimUrl: "https://www.tiktok.com/",
    cost: "free",
    industries: ALL,
    localOnly: false,
  },
  {
    id: "pinterest",
    name: "Pinterest",
    tier: 0,
    category: "social",
    claimUrl: "https://www.pinterest.com/",
    cost: "free",
    industries: ALL,
    localOnly: false,
    notes: "Claim the website domain for rich pins / analytics.",
  },
  {
    id: "crunchbase",
    name: "Crunchbase",
    tier: 0,
    category: "business-data",
    claimUrl: "https://www.crunchbase.com/",
    cost: "varies",
    industries: ALL,
    localOnly: false,
    notes: "Basic company profile free; strong entity signal for B2B.",
  },
  {
    id: "bbb",
    name: "Better Business Bureau (BBB)",
    tier: 0,
    category: "reviews",
    claimUrl: "https://www.bbb.org/",
    cost: "varies",
    industries: ALL,
    localOnly: true,
    notes:
      "Profile exists free; accreditation is paid. Check the local BBB chapter.",
  },
  {
    id: "trustpilot",
    name: "Trustpilot",
    tier: 0,
    category: "reviews",
    claimUrl: "https://www.trustpilot.com/",
    cost: "varies",
    industries: ALL,
    localOnly: false,
    notes: "Free plan covers claiming and basic review invites.",
  },
  {
    id: "foursquare",
    name: "Foursquare",
    tier: 0,
    category: "maps-and-search",
    claimUrl: "https://foursquare.com/",
    cost: "varies",
    industries: ALL,
    localOnly: true,
    notes: "Location data syndicates widely to apps and maps.",
  },
  {
    id: "mapquest",
    name: "MapQuest",
    tier: 0,
    category: "maps-and-search",
    claimUrl: "https://www.mapquest.com/",
    cost: "free",
    industries: ALL,
    localOnly: true,
  },

  // Tier 1 — local and industry listings.
  {
    id: "nextdoor",
    name: "Nextdoor Business",
    tier: 1,
    category: "local-marketplace",
    claimUrl: "https://nextdoor.com/",
    cost: "varies",
    industries: ALL,
    localOnly: true,
    notes: "Neighborhood recommendations; claiming free, ads paid.",
  },
  {
    id: "chamber-of-commerce",
    name: "Chamber of Commerce",
    tier: 1,
    category: "business-data",
    claimUrl: "https://www.uschamber.com/",
    cost: "paid",
    industries: ALL,
    localOnly: true,
    notes:
      "Join the local chamber, not just the national one — the local member directory is the listing that matters.",
  },
  {
    id: "yellow-pages",
    name: "Yellow Pages (YP.com)",
    tier: 1,
    category: "local-marketplace",
    claimUrl: "https://www.yellowpages.com/",
    cost: "varies",
    industries: ALL,
    localOnly: true,
  },
  {
    id: "angi",
    name: "Angi",
    tier: 1,
    category: "local-marketplace",
    claimUrl: "https://www.angi.com/",
    cost: "varies",
    industries: ["home-services", "contractors", "cleaning", "landscaping"],
    localOnly: true,
    notes: "Profile free; leads/ads paid.",
  },
  {
    id: "thumbtack",
    name: "Thumbtack",
    tier: 1,
    category: "local-marketplace",
    claimUrl: "https://www.thumbtack.com/",
    cost: "varies",
    industries: [
      "home-services",
      "contractors",
      "cleaning",
      "events",
      "fitness",
      "tutoring",
    ],
    localOnly: true,
    notes: "Profile free; pay per lead.",
  },
  {
    id: "houzz",
    name: "Houzz",
    tier: 1,
    category: "industry",
    claimUrl: "https://www.houzz.com/",
    cost: "varies",
    industries: [
      "home-services",
      "contractors",
      "interior-design",
      "architecture",
    ],
    localOnly: true,
  },
  {
    id: "healthgrades",
    name: "Healthgrades",
    tier: 1,
    category: "industry",
    claimUrl: "https://www.healthgrades.com/",
    cost: "varies",
    industries: ["healthcare", "dental", "medical"],
    localOnly: true,
  },
  {
    id: "zocdoc",
    name: "Zocdoc",
    tier: 1,
    category: "industry",
    claimUrl: "https://www.zocdoc.com/",
    cost: "paid",
    industries: ["healthcare", "dental", "medical", "mental-health"],
    localOnly: true,
  },
  {
    id: "psychology-today",
    name: "Psychology Today",
    tier: 1,
    category: "industry",
    claimUrl: "https://www.psychologytoday.com/",
    cost: "paid",
    industries: ["mental-health", "healthcare"],
    localOnly: true,
  },
  {
    id: "avvo",
    name: "Avvo",
    tier: 1,
    category: "industry",
    claimUrl: "https://www.avvo.com/",
    cost: "varies",
    industries: ["legal"],
    localOnly: true,
  },
  {
    id: "findlaw",
    name: "FindLaw",
    tier: 1,
    category: "industry",
    claimUrl: "https://www.findlaw.com/",
    cost: "varies",
    industries: ["legal"],
    localOnly: true,
  },
  {
    id: "tripadvisor",
    name: "TripAdvisor",
    tier: 1,
    category: "reviews",
    claimUrl: "https://www.tripadvisor.com/",
    cost: "varies",
    industries: ["hospitality", "restaurants", "travel", "attractions"],
    localOnly: true,
  },
  {
    id: "opentable",
    name: "OpenTable",
    tier: 1,
    category: "industry",
    claimUrl: "https://www.opentable.com/",
    cost: "paid",
    industries: ["restaurants", "hospitality"],
    localOnly: true,
  },
  {
    id: "zillow",
    name: "Zillow",
    tier: 1,
    category: "industry",
    claimUrl: "https://www.zillow.com/",
    cost: "varies",
    industries: ["real-estate"],
    localOnly: true,
  },
  {
    id: "realtor-com",
    name: "Realtor.com",
    tier: 1,
    category: "industry",
    claimUrl: "https://www.realtor.com/",
    cost: "varies",
    industries: ["real-estate"],
    localOnly: true,
  },
  {
    id: "cars-com",
    name: "Cars.com",
    tier: 1,
    category: "industry",
    claimUrl: "https://www.cars.com/",
    cost: "varies",
    industries: ["automotive"],
    localOnly: true,
  },
  {
    id: "the-knot",
    name: "The Knot",
    tier: 1,
    category: "industry",
    claimUrl: "https://www.theknot.com/",
    cost: "varies",
    industries: ["weddings", "events"],
    localOnly: true,
  },
  {
    id: "weddingwire",
    name: "WeddingWire",
    tier: 1,
    category: "industry",
    claimUrl: "https://www.weddingwire.com/",
    cost: "varies",
    industries: ["weddings", "events"],
    localOnly: true,
  },

  // Tier 2 — authority, content and PR profiles.
  {
    id: "medium",
    name: "Medium",
    tier: 2,
    category: "authority-content",
    claimUrl: "https://medium.com/",
    cost: "varies",
    industries: ALL,
    localOnly: false,
  },
  {
    id: "substack",
    name: "Substack",
    tier: 2,
    category: "authority-content",
    claimUrl: "https://substack.com/",
    cost: "free",
    industries: ALL,
    localOnly: false,
  },
  {
    id: "quora",
    name: "Quora",
    tier: 2,
    category: "authority-content",
    claimUrl: "https://www.quora.com/",
    cost: "free",
    industries: ALL,
    localOnly: false,
  },
  {
    id: "reddit",
    name: "Reddit",
    tier: 2,
    category: "authority-content",
    claimUrl: "https://www.reddit.com/",
    cost: "free",
    industries: ALL,
    localOnly: false,
    notes: "Participate genuinely; profile links alone carry little weight.",
  },
  {
    id: "github",
    name: "GitHub",
    tier: 2,
    category: "authority-content",
    claimUrl: "https://github.com/",
    cost: "varies",
    industries: ["technology", "software", "saas"],
    localOnly: false,
  },
  {
    id: "product-hunt",
    name: "Product Hunt",
    tier: 2,
    category: "authority-content",
    claimUrl: "https://www.producthunt.com/",
    cost: "free",
    industries: ["technology", "software", "saas"],
    localOnly: false,
  },
  {
    id: "featured",
    name: "Featured (HARO) expert profile",
    tier: 2,
    category: "pr",
    claimUrl: "https://featured.com/",
    cost: "varies",
    industries: ALL,
    localOnly: false,
    notes:
      "Journalist-request pitches; see pr-channels for cadence and limits.",
  },
  {
    id: "connectively",
    name: "Connectively expert profile",
    tier: 2,
    category: "pr",
    claimUrl: "https://www.connectively.us/",
    cost: "varies",
    industries: ALL,
    localOnly: false,
  },
  {
    id: "podcastguests",
    name: "PodcastGuests.com profile",
    tier: 2,
    category: "podcast",
    claimUrl: "https://podcastguests.com/",
    cost: "varies",
    industries: ALL,
    localOnly: false,
  },
  {
    id: "about-me",
    name: "About.me",
    tier: 2,
    category: "authority-content",
    claimUrl: "https://about.me/",
    cost: "varies",
    industries: ALL,
    localOnly: false,
  },
  {
    id: "gravatar",
    name: "Gravatar",
    tier: 2,
    category: "authority-content",
    claimUrl: "https://gravatar.com/",
    cost: "free",
    industries: ALL,
    localOnly: false,
    notes:
      "Verified profile tied to the business email; feeds WordPress/comment identity.",
  },
  {
    id: "slideshare",
    name: "SlideShare",
    tier: 2,
    category: "authority-content",
    claimUrl: "https://www.slideshare.net/",
    cost: "free",
    industries: ALL,
    localOnly: false,
  },
];

export function directoriesByTier(tier: DirectoryTier): DirectoryEntry[] {
  return DIRECTORY_SEED.filter((entry) => entry.tier === tier);
}

/**
 * Directories that apply to an industry tag (e.g. "legal", "restaurants").
 * Universal ("all") entries are always included. Pass `local: false` for a
 * business with no local presence to drop local-only listings.
 */
export function directoriesForIndustry(
  industry: string,
  options?: { local?: boolean },
): DirectoryEntry[] {
  const tag = industry.trim().toLowerCase();
  return DIRECTORY_SEED.filter((entry) => {
    if (options?.local === false && entry.localOnly) return false;
    return entry.industries.includes("all") || entry.industries.includes(tag);
  });
}

// ---------------------------------------------------------------------------
// Claim tracking
// ---------------------------------------------------------------------------

export type ClaimStatus =
  | "not-started"
  | "in-progress"
  | "claimed"
  | "verified"
  | "needs-fix"
  | "duplicate"
  | "not-applicable";

export type DirectoryClaim = {
  directoryId: string;
  status: ClaimStatus;
  listingUrl?: string;
  lastCheckedAt?: string;
  notes?: string;
};

export type ClaimSummary = {
  counts: Record<ClaimStatus, number>;
  /** Claimed+verified as a share of applicable directories, 0-100. */
  completionPercent: number;
};

export function summarizeClaims(
  claims: DirectoryClaim[],
  directories: DirectoryEntry[] = DIRECTORY_SEED,
): ClaimSummary {
  const counts: Record<ClaimStatus, number> = {
    "not-started": 0,
    "in-progress": 0,
    claimed: 0,
    verified: 0,
    "needs-fix": 0,
    duplicate: 0,
    "not-applicable": 0,
  };
  const byId = new Map(claims.map((claim) => [claim.directoryId, claim]));
  for (const directory of directories) {
    const status = byId.get(directory.id)?.status ?? "not-started";
    counts[status] += 1;
  }
  const applicable = directories.length - counts["not-applicable"];
  const done = counts.claimed + counts.verified;
  return {
    counts,
    completionPercent:
      applicable <= 0 ? 100 : Math.round((done / applicable) * 100),
  };
}

// ---------------------------------------------------------------------------
// NAP (name / address / phone) consistency
// ---------------------------------------------------------------------------

export type NapRecord = {
  name: string;
  streetAddress?: string;
  city?: string;
  /** State/region, abbreviation or full name. */
  region?: string;
  postalCode?: string;
  phone?: string;
  website?: string;
};

export type NapListing = NapRecord & {
  /** Directory id (see DIRECTORY_SEED) or "website" for the client's site. */
  sourceId: string;
  sourceName?: string;
};

/**
 * How much a wrong listing hurts, highest first. The website is the source
 * of truth search engines cross-check against, then the map platforms.
 */
export const NAP_SOURCE_PRIORITY: Record<string, number> = {
  website: 100,
  "google-business-profile": 95,
  "apple-business": 90,
  "bing-places": 85,
  yelp: 80,
  facebook: 75,
  instagram: 70,
  linkedin: 65,
  bbb: 60,
  trustpilot: 55,
  foursquare: 50,
  mapquest: 45,
  nextdoor: 40,
  "yellow-pages": 35,
};

const DEFAULT_SOURCE_PRIORITY = 25;

export function napSourcePriority(sourceId: string): number {
  return NAP_SOURCE_PRIORITY[sourceId] ?? DEFAULT_SOURCE_PRIORITY;
}

const LEGAL_SUFFIXES = new Set([
  "llc",
  "inc",
  "corp",
  "corporation",
  "co",
  "company",
  "ltd",
  "llp",
  "lp",
  "pc",
  "pllc",
]);

/** "Revenue Boomers, LLC" and "Revenue Boomers" normalize the same. */
export function normalizeBusinessName(name: string): string {
  const words = name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  while (words.length > 1 && LEGAL_SUFFIXES.has(words[words.length - 1]))
    words.pop();
  if (words[0] === "the") words.shift();
  return words.join(" ");
}

const STREET_SUFFIXES: Record<string, string> = {
  st: "street",
  street: "street",
  ave: "avenue",
  avenue: "avenue",
  blvd: "boulevard",
  boulevard: "boulevard",
  rd: "road",
  road: "road",
  dr: "drive",
  drive: "drive",
  ln: "lane",
  lane: "lane",
  ct: "court",
  court: "court",
  hwy: "highway",
  highway: "highway",
  pkwy: "parkway",
  parkway: "parkway",
  sq: "square",
  square: "square",
  pl: "place",
  place: "place",
  ter: "terrace",
  terrace: "terrace",
  cir: "circle",
  circle: "circle",
  trl: "trail",
  trail: "trail",
  fwy: "freeway",
  freeway: "freeway",
};

const DIRECTIONALS: Record<string, string> = {
  n: "north",
  north: "north",
  s: "south",
  south: "south",
  e: "east",
  east: "east",
  w: "west",
  west: "west",
  ne: "northeast",
  northeast: "northeast",
  nw: "northwest",
  northwest: "northwest",
  se: "southeast",
  southeast: "southeast",
  sw: "southwest",
  southwest: "southwest",
};

const UNIT_DESIGNATORS = new Set([
  "suite",
  "ste",
  "unit",
  "apt",
  "apartment",
  "room",
  "rm",
  "fl",
  "floor",
  "bldg",
  "building",
  "dept",
  "department",
]);

/**
 * "123 Main St., Ste 200" and "123 Main Street Suite 200" normalize the
 * same; "123 Main Street" (no suite) does not.
 */
export function normalizeStreetAddress(address: string): string {
  const tokens = address
    .toLowerCase()
    .replace(/#/g, " suite ")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  return tokens
    .map((token) => {
      if (UNIT_DESIGNATORS.has(token)) return "suite";
      return STREET_SUFFIXES[token] ?? DIRECTIONALS[token] ?? token;
    })
    .join(" ");
}

/** Digits only, US country code stripped: "+1 (702) 555-0100" -> "7025550100". */
export function normalizePhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) return digits.slice(1);
  return digits;
}

const US_STATES: Record<string, string> = {
  al: "alabama",
  ak: "alaska",
  az: "arizona",
  ar: "arkansas",
  ca: "california",
  co: "colorado",
  ct: "connecticut",
  de: "delaware",
  fl: "florida",
  ga: "georgia",
  hi: "hawaii",
  id: "idaho",
  il: "illinois",
  in: "indiana",
  ia: "iowa",
  ks: "kansas",
  ky: "kentucky",
  la: "louisiana",
  me: "maine",
  md: "maryland",
  ma: "massachusetts",
  mi: "michigan",
  mn: "minnesota",
  ms: "mississippi",
  mo: "missouri",
  mt: "montana",
  ne: "nebraska",
  nv: "nevada",
  nh: "new hampshire",
  nj: "new jersey",
  nm: "new mexico",
  ny: "new york",
  nc: "north carolina",
  nd: "north dakota",
  oh: "ohio",
  ok: "oklahoma",
  or: "oregon",
  pa: "pennsylvania",
  ri: "rhode island",
  sc: "south carolina",
  sd: "south dakota",
  tn: "tennessee",
  tx: "texas",
  ut: "utah",
  vt: "vermont",
  va: "virginia",
  wa: "washington",
  wv: "west virginia",
  wi: "wisconsin",
  wy: "wyoming",
  dc: "district of columbia",
};

/** "NV" and "Nevada" normalize the same. */
export function normalizeRegion(region: string): string {
  const cleaned = region.trim().toLowerCase().replace(/\./g, "");
  return US_STATES[cleaned] ?? cleaned;
}

/** ZIP+4 collapses to the 5-digit ZIP. */
export function normalizePostalCode(postalCode: string): string {
  const digits = postalCode.replace(/\D/g, "");
  return digits.length > 5 ? digits.slice(0, 5) : digits;
}

export type NapField =
  | "name"
  | "streetAddress"
  | "city"
  | "region"
  | "postalCode"
  | "phone";

const NAP_FIELD_WEIGHTS: Record<NapField, number> = {
  name: 25,
  streetAddress: 25,
  phone: 25,
  city: 10,
  postalCode: 10,
  region: 5,
};

const NAP_NORMALIZERS: Record<NapField, (value: string) => string> = {
  name: normalizeBusinessName,
  streetAddress: normalizeStreetAddress,
  city: (value) => value.trim().toLowerCase().replace(/\s+/g, " "),
  region: normalizeRegion,
  postalCode: normalizePostalCode,
  phone: normalizePhone,
};

export type NapMismatch = {
  field: NapField;
  /**
   * formatting: same value written differently (St. vs Street) — cosmetic.
   * different: genuinely different value. missing: absent on the listing.
   */
  kind: "formatting" | "different" | "missing";
  masterValue: string;
  listingValue: string;
  message: string;
};

export type NapComparison = {
  sourceId: string;
  sourceName: string;
  priority: number;
  /** 0-100 against the master record. */
  score: number;
  mismatches: NapMismatch[];
};

const FIELD_LABELS: Record<NapField, string> = {
  name: "Business name",
  streetAddress: "Street address",
  city: "City",
  region: "State/region",
  postalCode: "Postal code",
  phone: "Phone",
};

/**
 * Compare one listing against the master NAP record. Fields absent from
 * the master record are not checked (a service-area business may have no
 * street address to match). Formatting-only differences cost 10% of the
 * field weight; different/missing values cost the full weight.
 */
export function compareNap(
  master: NapRecord,
  listing: NapListing,
): NapComparison {
  const mismatches: NapMismatch[] = [];
  let score = 100;

  for (const field of Object.keys(NAP_FIELD_WEIGHTS) as NapField[]) {
    const masterValue = master[field]?.trim();
    if (!masterValue) continue;
    const listingValue = listing[field]?.trim() ?? "";
    const weight = NAP_FIELD_WEIGHTS[field];

    if (!listingValue) {
      score -= weight;
      mismatches.push({
        field,
        kind: "missing",
        masterValue,
        listingValue,
        message: `${FIELD_LABELS[field]} missing — should be "${masterValue}".`,
      });
    } else if (
      NAP_NORMALIZERS[field](masterValue) !==
      NAP_NORMALIZERS[field](listingValue)
    ) {
      score -= weight;
      mismatches.push({
        field,
        kind: "different",
        masterValue,
        listingValue,
        message: `${FIELD_LABELS[field]} differs: listing has "${listingValue}", master is "${masterValue}".`,
      });
    } else if (masterValue !== listingValue) {
      score -= weight * 0.1;
      mismatches.push({
        field,
        kind: "formatting",
        masterValue,
        listingValue,
        message: `${FIELD_LABELS[field]} matches but is formatted differently ("${listingValue}" vs "${masterValue}").`,
      });
    }
  }

  return {
    sourceId: listing.sourceId,
    sourceName:
      listing.sourceName ??
      DIRECTORY_SEED.find((entry) => entry.id === listing.sourceId)?.name ??
      listing.sourceId,
    priority: napSourcePriority(listing.sourceId),
    score: Math.max(0, Math.round(score)),
    mismatches,
  };
}

export type NapFix = {
  sourceId: string;
  sourceName: string;
  field: NapField;
  kind: "different" | "missing";
  action: string;
};

export type NapConsistencyReport = {
  /** Priority-weighted average score across listings, 0-100. */
  overallScore: number;
  /** Per-listing comparisons, highest-priority source first. */
  results: NapComparison[];
  /** Real mismatches to fix, most important source/field first. */
  fixList: NapFix[];
};

export function checkNapConsistency(
  master: NapRecord,
  listings: NapListing[],
): NapConsistencyReport {
  const results = sort(
    listings.map((listing) => compareNap(master, listing)),
    (a, b) => b.priority - a.priority,
  );

  const totalPriority = results.reduce((sum, r) => sum + r.priority, 0);
  const overallScore =
    totalPriority === 0
      ? 100
      : Math.round(
          results.reduce((sum, r) => sum + r.score * r.priority, 0) /
            totalPriority,
        );

  const fixList: NapFix[] = sort(
    results.flatMap((result) =>
      result.mismatches
        .filter(
          (
            mismatch,
          ): mismatch is NapMismatch & { kind: "different" | "missing" } =>
            mismatch.kind !== "formatting",
        )
        .map((mismatch) => ({
          sourceId: result.sourceId,
          sourceName: result.sourceName,
          field: mismatch.field,
          kind: mismatch.kind,
          action: `On ${result.sourceName}: ${mismatch.message}`,
          // Sort key only; stripped below.
          weight: result.priority * 100 + NAP_FIELD_WEIGHTS[mismatch.field],
        })),
    ),
    (a, b) => b.weight - a.weight,
  ).map(({ weight: _weight, ...fix }) => fix);

  return { overallScore, results, fixList };
}
