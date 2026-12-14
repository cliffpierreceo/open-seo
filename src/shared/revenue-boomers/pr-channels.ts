import { sort } from "remeda";

/**
 * PR workspace seed data (Revenue Boomers): journalist-request services,
 * podcast guest channels, listicle/award prospecting, and the DIY
 * journalist database + pitch tracker types.
 *
 * Pure, client-safe data and helpers only — nothing here sends a pitch.
 * Prices and limits are from Dec 2026 research and carry a recheck date;
 * verify before quoting them to a client.
 */

export type PrChannelKind =
  | "journalist-requests"
  | "podcast-guest"
  | "expert-profile"
  | "listicle-award";

export type PrChannelCost = "free" | "paid" | "freemium";

export type PrChannel = {
  id: string;
  name: string;
  kind: PrChannelKind;
  /** Null when the exact URL was not confirmed in research — verify first. */
  url: string | null;
  cost: PrChannelCost;
  /** Human-readable price, e.g. "$15/mo". Date-stamped by `priceAsOf`. */
  priceNote: string;
  /** yyyy-mm the price/limits were last verified. */
  priceAsOf: string;
  /** yyyy-mm-dd after which price/limits should be re-verified. */
  recheckBy: string;
  /** How often opportunities arrive, when that is the model. */
  cadence?: string;
  /** Pitch/response limits on the free or base plan. */
  limitNote?: string;
  bestFor: string;
  notes?: string;
};

const PRICE_AS_OF = "2026-12";
const RECHECK_BY = "2027-03-31";

export const PR_CHANNELS: PrChannel[] = [
  {
    id: "haro-featured",
    name: "HARO (via Featured)",
    kind: "journalist-requests",
    url: "https://featured.com/",
    cost: "free",
    priceNote: "Free",
    priceAsOf: PRICE_AS_OF,
    recheckBy: RECHECK_BY,
    cadence: "3 digests/day, Mon-Fri",
    bestFor: "High-volume expert-quote pitching to journalists on deadline.",
    notes:
      "Help A Reporter Out now runs through Featured; digests arrive by email and speed of reply matters more than length.",
  },
  {
    id: "source-of-sources",
    name: "Source of Sources",
    kind: "journalist-requests",
    url: "https://www.sourceofsources.com/",
    cost: "free",
    priceNote: "Free",
    priceAsOf: PRICE_AS_OF,
    recheckBy: RECHECK_BY,
    cadence: "Up to 3 emails/day",
    bestFor: "HARO-style requests with a tighter, less spammy list.",
    notes: "Founded by HARO's original creator; same reply-fast playbook.",
  },
  {
    id: "mentionmatch",
    name: "MentionMatch",
    kind: "journalist-requests",
    url: null,
    cost: "freemium",
    priceNote: "Free tier; paid plans exist — verify current pricing",
    priceAsOf: PRICE_AS_OF,
    recheckBy: RECHECK_BY,
    bestFor: "B2B-focused journalist requests matched to expert profiles.",
    notes: "Confirm the current URL and plan limits before relying on it.",
  },
  {
    id: "qwoted",
    name: "Qwoted",
    kind: "journalist-requests",
    url: "https://www.qwoted.com/",
    cost: "freemium",
    priceNote: "Free tier; paid plans for more pitches",
    priceAsOf: PRICE_AS_OF,
    recheckBy: RECHECK_BY,
    limitNote: "Free plan: 2 pitches/month",
    bestFor: "Finance/business journalists; profile-driven matching.",
    notes: "Spend the 2 free pitches only on exact-fit requests.",
  },
  {
    id: "featured",
    name: "Featured",
    kind: "expert-profile",
    url: "https://featured.com/",
    cost: "freemium",
    priceNote: "Free tier; paid plans exist — verify current pricing",
    priceAsOf: PRICE_AS_OF,
    recheckBy: RECHECK_BY,
    bestFor:
      "Answering publisher questions that become quoted expert roundups.",
    notes:
      "Also operates HARO; keep one expert profile consistent across both.",
  },
  {
    id: "connectively",
    name: "Connectively",
    kind: "expert-profile",
    url: "https://www.connectively.us/",
    cost: "freemium",
    priceNote: "Free tier; paid plans exist — verify current pricing",
    priceAsOf: PRICE_AS_OF,
    recheckBy: RECHECK_BY,
    bestFor: "Expert sourcing requests from journalists and content teams.",
  },
  {
    id: "podcastguests",
    name: "PodcastGuests.com",
    kind: "podcast-guest",
    url: "https://podcastguests.com/",
    cost: "freemium",
    priceNote: "Free newsletter; paid membership for the full database",
    priceAsOf: PRICE_AS_OF,
    recheckBy: RECHECK_BY,
    cadence: "Newsletter of shows seeking guests",
    bestFor: "Free podcast guest leads without a matching platform fee.",
  },
  {
    id: "matchmaker-fm",
    name: "MatchMaker.fm",
    kind: "podcast-guest",
    url: "https://matchmaker.fm/",
    cost: "paid",
    priceNote: "$15/mo",
    priceAsOf: PRICE_AS_OF,
    recheckBy: RECHECK_BY,
    bestFor: "Podcast guest/host matching with a searchable show directory.",
  },
  {
    id: "podmatch",
    name: "PodMatch",
    kind: "podcast-guest",
    url: "https://podmatch.com/",
    cost: "paid",
    priceNote: "$32/mo for guests",
    priceAsOf: PRICE_AS_OF,
    recheckBy: RECHECK_BY,
    bestFor:
      "Algorithmic podcast guest matching; higher volume than newsletters.",
  },
];

export function prChannelsByKind(kind: PrChannelKind): PrChannel[] {
  return PR_CHANNELS.filter((channel) => channel.kind === kind);
}

/** Channels usable without paying (free or a real free tier). */
export function freePrChannels(): PrChannel[] {
  return PR_CHANNELS.filter((channel) => channel.cost !== "paid");
}

/** Channels whose price/limit research is past its recheck date. */
export function prChannelsNeedingRecheck(today: string | Date): PrChannel[] {
  const todayIso =
    today instanceof Date ? today.toISOString().slice(0, 10) : today;
  return PR_CHANNELS.filter((channel) => channel.recheckBy < todayIso);
}

// ---------------------------------------------------------------------------
// Listicle / award prospecting queries
// ---------------------------------------------------------------------------

/**
 * Search-operator queries for finding "best X" listicles and award pages
 * worth pitching for inclusion. Meant to be run by a person in a search
 * engine — this module never runs them.
 */
export function listicleProspectingQueries(
  category: string,
  options?: { location?: string; year?: number },
): string[] {
  const topic = category.trim();
  if (!topic) return [];
  const queries = [
    `best ${topic}`,
    `top ${topic} companies`,
    `best ${topic} companies`,
    `intitle:"best" ${topic}`,
    `intitle:"top" ${topic} companies`,
    `${topic} awards`,
    `best ${topic} awards`,
    `${topic} "nominate" award`,
    `${topic} "submit your company" list`,
    `"best ${topic}" -site:yelp.com -site:angi.com`,
  ];
  if (options?.year) {
    queries.push(`best ${topic} ${options.year}`);
    queries.push(`${topic} awards ${options.year}`);
  }
  const location = options?.location?.trim();
  if (location) {
    queries.push(`best ${topic} in ${location}`);
    queries.push(`top ${topic} companies ${location}`);
    queries.push(`${location} ${topic} awards`);
  }
  return [...new Set(queries)];
}

// ---------------------------------------------------------------------------
// DIY journalist database
// ---------------------------------------------------------------------------

/** How a journalist contact was found; bylines/mastheads are public sources. */
export type JournalistSource =
  | "byline"
  | "masthead"
  | "social-profile"
  | "referral"
  | "database"
  | "inbound";

export type JournalistContact = {
  id: string;
  name: string;
  outlet: string;
  /** Coverage area, e.g. "small business", "local Las Vegas news". */
  beat: string;
  /** Article that surfaced them — proof the beat fit is real. */
  bylineUrl?: string;
  /** Only publicly listed addresses; never guessed patterns. */
  email?: string;
  source: JournalistSource;
  /** Social profile URL (X/LinkedIn) when that is the contact route. */
  profileUrl?: string;
  lastPitchedAt?: string;
  notes?: string;
};

/** Journalists covering a beat keyword, most recently pitched last. */
export function journalistsForBeat(
  contacts: JournalistContact[],
  beatKeyword: string,
): JournalistContact[] {
  const keyword = beatKeyword.trim().toLowerCase();
  if (!keyword) return [];
  return sort(
    contacts.filter(
      (contact) =>
        contact.beat.toLowerCase().includes(keyword) ||
        contact.outlet.toLowerCase().includes(keyword),
    ),
    (a, b) => (a.lastPitchedAt ?? "").localeCompare(b.lastPitchedAt ?? ""),
  );
}

// ---------------------------------------------------------------------------
// Pitch tracker
// ---------------------------------------------------------------------------

export type PrPitchStage =
  | "idea"
  | "pitched"
  | "follow-up"
  | "accepted"
  | "published"
  | "declined"
  | "no-response";

export const PR_PITCH_STAGES: Array<{
  id: PrPitchStage;
  label: string;
  terminal: boolean;
}> = [
  { id: "idea", label: "Idea", terminal: false },
  { id: "pitched", label: "Pitched", terminal: false },
  { id: "follow-up", label: "Follow-up", terminal: false },
  { id: "accepted", label: "Accepted", terminal: false },
  { id: "published", label: "Published", terminal: true },
  { id: "declined", label: "Declined", terminal: true },
  { id: "no-response", label: "No response", terminal: true },
];

export type PrPitch = {
  id: string;
  /** PR_CHANNELS id, when the pitch came through a channel. */
  channelId?: string;
  /** JournalistContact id, when pitched direct. */
  journalistId?: string;
  outlet?: string;
  topic: string;
  stage: PrPitchStage;
  pitchedAt?: string;
  followUpDueAt?: string;
  publishedUrl?: string;
  notes?: string;
};

export function summarizePrPitches(
  pitches: PrPitch[],
): Record<PrPitchStage, number> {
  const counts = Object.fromEntries(
    PR_PITCH_STAGES.map((stage) => [stage.id, 0]),
  ) as Record<PrPitchStage, number>;
  for (const pitch of pitches) counts[pitch.stage] += 1;
  return counts;
}

/** Open pitches whose follow-up date has arrived, earliest first. */
export function pitchesDueForFollowUp(
  pitches: PrPitch[],
  today: string | Date,
): PrPitch[] {
  const todayIso =
    today instanceof Date ? today.toISOString().slice(0, 10) : today;
  return sort(
    pitches.filter(
      (pitch) =>
        (pitch.stage === "pitched" || pitch.stage === "follow-up") &&
        pitch.followUpDueAt != null &&
        pitch.followUpDueAt <= todayIso,
    ),
    (a, b) => (a.followUpDueAt ?? "").localeCompare(b.followUpDueAt ?? ""),
  );
}
