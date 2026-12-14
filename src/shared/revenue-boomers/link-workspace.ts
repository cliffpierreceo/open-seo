/* eslint-disable max-lines -- Revenue Boomers agency module: pipeline + seed sources colocated to keep the fork surface isolated. */
import { identity, sortBy } from "remeda";
/**
 * Link building / digital PR pipeline model (Revenue Boomers).
 *
 * Pure, client-safe logic and seed data only: no fetching, no scraping, no
 * automated outreach or submission. Callers supply facts they gathered
 * themselves (scores, fetched-page checks, backlink snapshots) and this
 * module evaluates them.
 */

export type LinkProspectType =
  | "guest-post"
  | "citation"
  | "profile"
  | "haro"
  | "listicle"
  | "podcast"
  | "publisher"
  | "broken-link"
  | "unlinked-mention";

export const LINK_PROSPECT_TYPES: Array<{
  id: LinkProspectType;
  label: string;
  description: string;
}> = [
  {
    id: "guest-post",
    label: "Guest post",
    description: "Article placed on a third-party site with a contextual link.",
  },
  {
    id: "citation",
    label: "Citation",
    description: "Directory / local listing carrying name, address, phone.",
  },
  {
    id: "profile",
    label: "Profile",
    description: "Brand or expert profile page on an authority platform.",
  },
  {
    id: "haro",
    label: "HARO / journalist request",
    description: "Expert quote pitched in response to a journalist request.",
  },
  {
    id: "listicle",
    label: "Listicle inclusion",
    description: "Added to an existing 'best/top' roundup article.",
  },
  {
    id: "podcast",
    label: "Podcast",
    description: "Guest appearance with show-notes link.",
  },
  {
    id: "publisher",
    label: "Publisher placement",
    description: "Paid or negotiated placement on a publisher site.",
  },
  {
    id: "broken-link",
    label: "Broken link replacement",
    description: "Offer a live replacement for a dead outbound link.",
  },
  {
    id: "unlinked-mention",
    label: "Unlinked mention",
    description: "Brand already mentioned without a link; ask to link it.",
  },
];

export type LinkStage =
  | "prospect"
  | "pitched"
  | "follow-up"
  | "draft"
  | "placed"
  | "live"
  | "lost"
  | "rejected";

/** Pipeline order; `lost` and `rejected` are terminal exits, not steps. */
export const LINK_STAGES: Array<{
  id: LinkStage;
  label: string;
  terminal: boolean;
}> = [
  { id: "prospect", label: "Prospect", terminal: false },
  { id: "pitched", label: "Pitched", terminal: false },
  { id: "follow-up", label: "Follow-up", terminal: false },
  { id: "draft", label: "Draft", terminal: false },
  { id: "placed", label: "Placed", terminal: false },
  { id: "live", label: "Live", terminal: false },
  { id: "lost", label: "Lost", terminal: true },
  { id: "rejected", label: "Rejected", terminal: true },
];

export function isTerminalLinkStage(stage: LinkStage): boolean {
  return stage === "lost" || stage === "rejected";
}

/** Rel attribute a placement is expected to carry. `unknown` = not yet asked. */
export type LinkPolicy =
  | "dofollow"
  | "sponsored"
  | "ugc"
  | "nofollow"
  | "unknown";

export type Contactability =
  | "none"
  | "form-only"
  | "public-email"
  | "known-contact";

export type LinkProspect = {
  id: string;
  type: LinkProspectType;
  stage: LinkStage;
  /** Site or outlet name, e.g. "Example Blog". */
  name: string;
  url: string;
  contactName?: string;
  contactEmail?: string;
  /** 0-10: how relevant the site's audience is to the client. */
  relevance?: number;
  /** Open PageRank, 0-10 (free metric from Open PageRank / DomCop). */
  openPageRank?: number | null;
  /** Estimated monthly organic traffic; null/undefined = unknown. */
  trafficEstimateMonthly?: number | null;
  /** 0-10: how well the site's topics match the client's topics. */
  topicalFit?: number;
  /** Placement fee in USD; 0 = free, null/undefined = not quoted yet. */
  feeUsd?: number | null;
  linkPolicy?: LinkPolicy;
  contactability?: Contactability;
  targetUrl?: string;
  anchorText?: string;
  notes?: string;
  createdAt?: string;
  updatedAt?: string;
};

export type ProspectScoreInput = Pick<
  LinkProspect,
  | "relevance"
  | "openPageRank"
  | "trafficEstimateMonthly"
  | "topicalFit"
  | "feeUsd"
  | "linkPolicy"
  | "contactability"
>;

export type ProspectGrade = "strong" | "good" | "maybe" | "weak";

export type ProspectScore = {
  /** 0-100. */
  score: number;
  grade: ProspectGrade;
  /** Points earned per factor, for explaining the score in the UI. */
  breakdown: {
    relevance: number;
    topicalFit: number;
    openPageRank: number;
    traffic: number;
    linkPolicy: number;
    contactability: number;
    fee: number;
  };
  reasons: string[];
};

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

const round1 = (value: number) => Math.round(value * 10) / 10;

/**
 * Score a link prospect 0-100.
 *
 * Weights: relevance 25, topical fit 20, Open PageRank 20, traffic 15,
 * link policy 10, contactability 5, fee 5. A missing factor earns 40% of
 * its weight (neutral) rather than zero, so an unresearched prospect is not
 * buried under a researched-but-mediocre one; the reason list says what is
 * still unknown so it can be filled in.
 */
export function scoreLinkProspect(input: ProspectScoreInput): ProspectScore {
  const reasons: string[] = [];

  const scaled = (
    value: number | null | undefined,
    weight: number,
    label: string,
    strongAt: number,
    weakAt: number,
  ): number => {
    if (value == null || Number.isNaN(value)) {
      reasons.push(`${label} unknown — research before pitching.`);
      return weight * 0.4;
    }
    const points = (clamp(value, 0, 10) / 10) * weight;
    if (value >= strongAt) reasons.push(`Strong ${label} (${value}/10).`);
    else if (value <= weakAt) reasons.push(`Weak ${label} (${value}/10).`);
    return points;
  };

  const relevance = scaled(input.relevance, 25, "relevance", 8, 3);
  const topicalFit = scaled(input.topicalFit, 20, "topical fit", 8, 3);
  const openPageRank = scaled(input.openPageRank, 20, "Open PageRank", 6, 2);

  let traffic: number;
  if (input.trafficEstimateMonthly == null) {
    traffic = 15 * 0.4;
    reasons.push("Traffic estimate unknown — research before pitching.");
  } else {
    // Log scale: ~100/mo ≈ 5 pts, 10k/mo ≈ 10 pts, 1M/mo ≈ 15 pts.
    traffic =
      clamp(
        Math.log10(Math.max(0, input.trafficEstimateMonthly) + 1) / 6,
        0,
        1,
      ) * 15;
    if (input.trafficEstimateMonthly >= 50_000)
      reasons.push(
        `High traffic (~${input.trafficEstimateMonthly.toLocaleString("en-US")}/mo).`,
      );
    else if (input.trafficEstimateMonthly < 500)
      reasons.push(
        `Low traffic (~${input.trafficEstimateMonthly.toLocaleString("en-US")}/mo).`,
      );
  }

  const policyPoints: Record<LinkPolicy, number> = {
    dofollow: 10,
    ugc: 6,
    sponsored: 5,
    nofollow: 4,
    unknown: 5,
  };
  const policy = input.linkPolicy ?? "unknown";
  const linkPolicy = policyPoints[policy];
  if (policy === "dofollow") reasons.push("Dofollow link policy.");
  else if (policy === "sponsored")
    reasons.push("Sponsored rel — legitimate, but passes no ranking credit.");
  else if (policy === "nofollow" || policy === "ugc")
    reasons.push(`${policy} rel — referral/brand value only.`);
  else reasons.push("Link policy unknown — confirm rel before paying.");

  const contactPoints: Record<Contactability, number> = {
    "known-contact": 5,
    "public-email": 4,
    "form-only": 2,
    none: 0,
  };
  const contactability = contactPoints[input.contactability ?? "none"];
  if (!input.contactability || input.contactability === "none")
    reasons.push("No contact route found yet.");
  else if (input.contactability === "form-only")
    reasons.push("Contact form only — expect a slower reply.");

  let fee: number;
  if (input.feeUsd == null) {
    fee = 2;
    reasons.push("Fee not quoted yet.");
  } else if (input.feeUsd <= 0) {
    fee = 5;
    reasons.push("Free placement.");
  } else if (input.feeUsd <= 100) fee = 4;
  else if (input.feeUsd <= 300) fee = 3;
  else if (input.feeUsd <= 750) fee = 2;
  else if (input.feeUsd <= 1500) fee = 1;
  else {
    fee = 0;
    reasons.push(`Expensive placement ($${input.feeUsd}).`);
  }

  const breakdown = {
    relevance: round1(relevance),
    topicalFit: round1(topicalFit),
    openPageRank: round1(openPageRank),
    traffic: round1(traffic),
    linkPolicy: round1(linkPolicy),
    contactability: round1(contactability),
    fee: round1(fee),
  };
  const score = Math.round(
    clamp(
      breakdown.relevance +
        breakdown.topicalFit +
        breakdown.openPageRank +
        breakdown.traffic +
        breakdown.linkPolicy +
        breakdown.contactability +
        breakdown.fee,
      0,
      100,
    ),
  );
  const grade: ProspectGrade =
    score >= 75
      ? "strong"
      : score >= 55
        ? "good"
        : score >= 35
          ? "maybe"
          : "weak";

  return { score, grade, breakdown, reasons };
}

/** Counts per stage, for a pipeline board header. */
export function summarizeLinkPipeline(
  prospects: Array<Pick<LinkProspect, "stage">>,
): Record<LinkStage, number> {
  const counts = Object.fromEntries(
    LINK_STAGES.map((stage) => [stage.id, 0]),
  ) as Record<LinkStage, number>;
  for (const prospect of prospects) counts[prospect.stage] += 1;
  return counts;
}

// ---------------------------------------------------------------------------
// Placement live / lost check
// ---------------------------------------------------------------------------

/** Facts about a placement page, gathered by whatever fetched it. */
export type PlacementPageFacts = {
  /** HTTP status of the final response; null = fetch failed entirely. */
  status: number | null;
  /** Whether a link to the target URL was found on the page. */
  linkPresent: boolean;
  /** Rel attribute on that link, e.g. "nofollow sponsored"; null = none. */
  rel?: string | null;
  /** Anchor text of that link. */
  anchor?: string | null;
  /** False when the page is noindex; null/undefined = not checked. */
  indexable?: boolean | null;
  /** Anchor that was agreed, to flag silent changes. */
  expectedAnchor?: string | null;
};

export type PlacementVerdict =
  | "live"
  | "live-nofollow"
  | "live-not-indexable"
  | "missing-link"
  | "redirect"
  | "page-error"
  | "unreachable";

export type PlacementEvaluation = {
  verdict: PlacementVerdict;
  /** True only for a live, indexable, credit-passing link. */
  ok: boolean;
  issues: string[];
};

export function parseRelTokens(rel: string | null | undefined): string[] {
  if (!rel) return [];
  return sortBy(
    [...new Set(rel.toLowerCase().split(/\s+/).filter(Boolean))],
    identity(),
  );
}

export function evaluatePlacement(
  facts: PlacementPageFacts,
): PlacementEvaluation {
  if (facts.status == null || facts.status === 0) {
    return {
      verdict: "unreachable",
      ok: false,
      issues: ["Page could not be fetched — retry before marking lost."],
    };
  }
  if (facts.status >= 400) {
    return {
      verdict: "page-error",
      ok: false,
      issues: [`Page returned HTTP ${facts.status}.`],
    };
  }
  if (facts.status >= 300) {
    return {
      verdict: "redirect",
      ok: false,
      issues: [
        `Page redirects (HTTP ${facts.status}) — check the destination still carries the link.`,
      ],
    };
  }
  if (!facts.linkPresent) {
    return {
      verdict: "missing-link",
      ok: false,
      issues: ["Link to the target URL is no longer on the page."],
    };
  }

  const issues: string[] = [];
  const relTokens = parseRelTokens(facts.rel);
  const noCredit = relTokens.some((token) =>
    ["nofollow", "sponsored", "ugc"].includes(token),
  );
  if (noCredit)
    issues.push(
      `Link rel is "${relTokens.join(" ")}" — passes no ranking credit.`,
    );
  if (facts.indexable === false)
    issues.push("Page is noindex — the link will not be indexed.");
  if (!facts.anchor || !facts.anchor.trim())
    issues.push("Link has no anchor text (image or empty link).");
  else if (
    facts.expectedAnchor &&
    facts.anchor.trim().toLowerCase() !==
      facts.expectedAnchor.trim().toLowerCase()
  )
    issues.push(
      `Anchor changed: expected "${facts.expectedAnchor}", found "${facts.anchor.trim()}".`,
    );

  if (facts.indexable === false)
    return { verdict: "live-not-indexable", ok: false, issues };
  if (noCredit) return { verdict: "live-nofollow", ok: false, issues };
  return { verdict: "live", ok: true, issues };
}

// ---------------------------------------------------------------------------
// Backlink snapshot diff
// ---------------------------------------------------------------------------

export type BacklinkSnapshotEntry = {
  sourceUrl: string;
  targetUrl: string;
  anchor?: string | null;
  rel?: string | null;
};

export type BacklinkChange = {
  before: BacklinkSnapshotEntry;
  after: BacklinkSnapshotEntry;
  changes: Array<"anchor" | "rel">;
};

export type BacklinkDiff = {
  added: BacklinkSnapshotEntry[];
  lost: BacklinkSnapshotEntry[];
  changed: BacklinkChange[];
  unchangedCount: number;
};

/** Canonical form so trailing slashes / host case / fragments don't diff. */
export function normalizeBacklinkUrl(url: string): string {
  try {
    const parsed = new URL(url.trim());
    parsed.hostname = parsed.hostname.toLowerCase();
    parsed.hash = "";
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith("/"))
      parsed.pathname = parsed.pathname.slice(0, -1);
    return parsed.toString();
  } catch {
    return url.trim().toLowerCase();
  }
}

const backlinkKey = (entry: BacklinkSnapshotEntry) =>
  `${normalizeBacklinkUrl(entry.sourceUrl)} -> ${normalizeBacklinkUrl(entry.targetUrl)}`;

const normalizeAnchor = (anchor: string | null | undefined) =>
  (anchor ?? "").trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Diff two backlink snapshots (e.g. monthly exports). Entries are matched
 * on source+target URL; a matched pair whose anchor or rel changed is
 * reported under `changed`, not as a loss plus an addition.
 */
export function diffBacklinkSnapshots(
  before: BacklinkSnapshotEntry[],
  after: BacklinkSnapshotEntry[],
): BacklinkDiff {
  const beforeByKey = new Map(
    before.map((entry) => [backlinkKey(entry), entry]),
  );
  const afterByKey = new Map(after.map((entry) => [backlinkKey(entry), entry]));

  const added: BacklinkSnapshotEntry[] = [];
  const changed: BacklinkChange[] = [];
  let unchangedCount = 0;

  for (const [key, afterEntry] of afterByKey) {
    const beforeEntry = beforeByKey.get(key);
    if (!beforeEntry) {
      added.push(afterEntry);
      continue;
    }
    const changes: BacklinkChange["changes"] = [];
    if (
      normalizeAnchor(beforeEntry.anchor) !== normalizeAnchor(afterEntry.anchor)
    )
      changes.push("anchor");
    if (
      parseRelTokens(beforeEntry.rel).join(" ") !==
      parseRelTokens(afterEntry.rel).join(" ")
    )
      changes.push("rel");
    if (changes.length > 0)
      changed.push({ before: beforeEntry, after: afterEntry, changes });
    else unchangedCount += 1;
  }

  const lost = [...beforeByKey.entries()]
    .filter(([key]) => !afterByKey.has(key))
    .map(([, entry]) => entry);

  return { added, lost, changed, unchangedCount };
}

// ---------------------------------------------------------------------------
// Guest-post prospecting queries
// ---------------------------------------------------------------------------

/**
 * Search-operator queries for finding guest-post targets by hand. These are
 * meant to be pasted into a search engine by a person — this module never
 * runs them.
 */
export function guestPostSearchQueries(
  niche: string,
  options?: { location?: string },
): string[] {
  const topic = niche.trim();
  if (!topic) return [];
  const queries = [
    `${topic} "write for us"`,
    `${topic} "guest post"`,
    `${topic} "submit a guest post"`,
    `${topic} "contribute to"`,
    `${topic} "contributor guidelines"`,
    `${topic} "guest author"`,
    `${topic} "become a contributor"`,
    `intitle:"write for us" ${topic}`,
    `inurl:write-for-us ${topic}`,
    `inurl:guest-post ${topic}`,
    `${topic} "accepting guest posts"`,
    `${topic} blog "write for us" -"guest post service"`,
  ];
  const location = options?.location?.trim();
  if (location) {
    queries.push(`${topic} ${location} "write for us"`);
    queries.push(`${location} ${topic} blog "contribute"`);
  }
  return [...new Set(queries)];
}

// ---------------------------------------------------------------------------
// Seed guest-post source lists (provenance, not guarantees)
// ---------------------------------------------------------------------------

export type GuestPostSeedSource = {
  id: string;
  name: string;
  /** Null when the exact list URL was not confirmed in research. */
  url: string | null;
  /** Sites on the list when last checked. */
  siteCount: number;
  /** Of those, how many were still accepting posts when checked. */
  stillOpenCount?: number;
  /** ISO date (yyyy-mm-dd) the list was last rechecked. */
  lastRechecked: string;
  provenance: string;
  notes: string;
};

/**
 * Published guest-post lists found in Dec 2026 research. These are seed
 * SOURCES to re-verify site by site — inclusion on a list never guarantees
 * a site still accepts posts, is relevant, or is worth pitching.
 */
export const GUEST_POST_SEED_SOURCES: GuestPostSeedSource[] = [
  {
    id: "rankaim",
    name: "RankAim — Websites That Accept Guest Posts",
    url: "https://rankaim.co/blog/websites-that-accept-guest-posts/",
    siteCount: 42,
    lastRechecked: "2026-12-04",
    provenance: "Revenue Boomers research, rechecked 2026-12-04.",
    notes: "Small, recently rechecked list; verify each site before pitching.",
  },
  {
    id: "peplio",
    name: "Peplio guest-post list",
    url: null,
    siteCount: 237,
    stillOpenCount: 30,
    lastRechecked: "2026-11-14",
    provenance: "Revenue Boomers research, checked 2026-11-14.",
    notes:
      "Only 30 of 237 listed sites were still open when checked — expect most entries to be dead ends. Confirm the list URL before use.",
  },
  {
    id: "happierleads",
    name: "Happierleads guest-post list",
    url: null,
    siteCount: 164,
    lastRechecked: "2026-11-14",
    provenance: "Revenue Boomers research, checked 2026-11-14.",
    notes:
      "Large list; spot-check relevance and whether posts are still accepted. Confirm the list URL before use.",
  },
];

export type SeedSourceFreshness = {
  daysSinceRecheck: number;
  level: "fresh" | "aging" | "stale";
  warning: string | null;
};

const parseIsoDateUtc = (value: string | Date): number => {
  if (value instanceof Date) return value.getTime();
  const [year, month, day] = value.split("-").map(Number);
  return Date.UTC(year, (month ?? 1) - 1, day ?? 1);
};

/**
 * Guest-post lists decay fast (see the Peplio still-open rate above), so a
 * list unrechecked for 45+ days is aging and 90+ days is stale.
 */
export function seedSourceFreshness(
  source: Pick<GuestPostSeedSource, "name" | "lastRechecked">,
  today: string | Date,
): SeedSourceFreshness {
  const daysSinceRecheck = Math.max(
    0,
    Math.floor(
      (parseIsoDateUtc(today) - parseIsoDateUtc(source.lastRechecked)) /
        86_400_000,
    ),
  );
  if (daysSinceRecheck > 90) {
    return {
      daysSinceRecheck,
      level: "stale",
      warning: `"${source.name}" was last rechecked ${daysSinceRecheck} days ago (${source.lastRechecked}). Treat every site on it as unverified until rechecked.`,
    };
  }
  if (daysSinceRecheck > 45) {
    return {
      daysSinceRecheck,
      level: "aging",
      warning: `"${source.name}" was last rechecked ${daysSinceRecheck} days ago (${source.lastRechecked}) — spot-check sites before pitching.`,
    };
  }
  return { daysSinceRecheck, level: "fresh", warning: null };
}
