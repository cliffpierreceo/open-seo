// Pure, client-safe agency operations helpers for Revenue Boomers: content
// workflow model, SOP checklist templates (as data), revenue attribution,
// SERP volatility annotations, and brand-monitoring query generation.
import { identity, sort, sortBy } from "remeda";

// ---------------------------------------------------------------------------
// Content calendar / status model
// ---------------------------------------------------------------------------

export const CONTENT_STATUSES = [
  "idea",
  "brief",
  "draft",
  "review",
  "approved",
  "published",
] as const;

export type ContentStatus = (typeof CONTENT_STATUSES)[number];

export interface ContentItem {
  id: string;
  title: string;
  status: ContentStatus;
  author?: string;
  reviewer?: string;
  targetKeyword?: string;
  targetUrl?: string;
  dueDate?: string; // ISO date
  publishedUrl?: string;
  publishedAt?: string; // ISO date
}

/**
 * Forward moves go one step at a time (no skipping review). Backward moves
 * are allowed to any earlier status (e.g. review sends a draft back), except
 * published items cannot silently un-publish through this helper.
 */
export function canTransition(from: ContentStatus, to: ContentStatus): boolean {
  if (from === to) return false;
  if (from === "published") return false;
  const fromIdx = CONTENT_STATUSES.indexOf(from);
  const toIdx = CONTENT_STATUSES.indexOf(to);
  return toIdx === fromIdx + 1 || toIdx < fromIdx;
}

export interface TransitionResult {
  ok: boolean;
  item: ContentItem;
  errors: string[];
}

export function transitionContentItem(
  item: ContentItem,
  to: ContentStatus,
  patch: Partial<ContentItem> = {},
): TransitionResult {
  const next: ContentItem = { ...item, ...patch, status: to };
  const errors: string[] = [];

  if (!canTransition(item.status, to)) {
    errors.push(
      `Cannot move content from "${item.status}" to "${to}"; forward moves go one step at a time and published items stay published.`,
    );
  }
  if (to === "draft" && !next.author) {
    errors.push("A draft needs an author.");
  }
  if (to === "review") {
    if (!next.reviewer) errors.push("Review needs a reviewer.");
    if (next.reviewer && next.author && next.reviewer === next.author) {
      errors.push("Reviewer must be different from the author.");
    }
  }
  if (to === "approved" && !next.reviewer) {
    errors.push("Approval needs a reviewer on record.");
  }
  if (to === "published" && !next.publishedUrl) {
    errors.push("Publishing needs the published URL.");
  }

  if (errors.length > 0) return { ok: false, item, errors };
  if (to === "published" && !next.publishedAt) {
    next.publishedAt = new Date().toISOString().slice(0, 10);
  }
  return { ok: true, item: next, errors: [] };
}

export function isOverdue(item: ContentItem, today: string): boolean {
  return (
    item.status !== "published" &&
    item.dueDate !== undefined &&
    item.dueDate < today
  );
}

export function contentPipelineCounts(
  items: ContentItem[],
): Record<ContentStatus, number> {
  const counts = Object.fromEntries(
    CONTENT_STATUSES.map((s) => [s, 0]),
  ) as Record<ContentStatus, number>;
  for (const item of items) counts[item.status] += 1;
  return counts;
}

// ---------------------------------------------------------------------------
// SOP checklist templates (data, not code paths)
// ---------------------------------------------------------------------------

export interface ChecklistTemplate {
  id: string;
  title: string;
  items: string[];
}

export const CHECKLIST_TEMPLATES: ChecklistTemplate[] = [
  {
    id: "blog-publish",
    title: "Blog publish checklist",
    items: [
      "Target keyword in title, H1, first paragraph, and URL slug",
      "Meta title <= 60 chars, meta description <= 155 chars",
      "FAQ section at the bottom answering People Also Ask questions",
      "At least 5 internal links to service/city pages, descriptive anchors",
      "Images have alt text, descriptive filenames, width/height set",
      "Author is set; date published is today",
      "URL submitted for indexing; added to rank tracker",
      "Shared to LinkedIn article/post queue",
    ],
  },
  {
    id: "link-placement-qa",
    title: "Link placement QA",
    items: [
      "Placement page is indexed and returns 200",
      "Link is dofollow (or nofollow was agreed in writing)",
      "Anchor text matches the agreed anchor, natural in context",
      "Target URL is the agreed canonical page, no redirect chain",
      "Site has real traffic and topical relevance; not a link farm",
      "Placement recorded in tracker with date, cost, and seller",
      "Screenshot/URL proof saved for the client report",
    ],
  },
  {
    id: "citation-claim",
    title: "Citation claim checklist",
    items: [
      "Business name, address, phone (NAP) match the master record exactly",
      "Primary category and service areas filled in",
      "Website URL points to the correct location/service page",
      "Hours, photos, and description added",
      "Claim verified (email/phone/postcard) and login recorded",
      "Listing URL saved to the citation tracker",
    ],
  },
  {
    id: "monthly-client-report",
    title: "Monthly client report checklist",
    items: [
      "Rankings pulled and compared to last month",
      "Traffic potential vs actual updated",
      "Work log complete: articles, links placed/lost, citations",
      "Competitor changes noted",
      "Next actions written in plain language with dates",
      "Report proofread; client name and period correct",
      "Sent and logged; follow-up call offered",
    ],
  },
];

export interface ChecklistInstance {
  templateId: string;
  title: string;
  items: { label: string; done: boolean }[];
}

export function instantiateChecklist(templateId: string): ChecklistInstance {
  const template = CHECKLIST_TEMPLATES.find((t) => t.id === templateId);
  if (!template) throw new Error(`Unknown checklist template: ${templateId}`);
  return {
    templateId: template.id,
    title: template.title,
    items: template.items.map((label) => ({ label, done: false })),
  };
}

export function checklistProgress(instance: ChecklistInstance): {
  done: number;
  total: number;
  pct: number;
  complete: boolean;
} {
  const done = instance.items.filter((i) => i.done).length;
  const total = instance.items.length;
  return {
    done,
    total,
    pct: total === 0 ? 100 : Math.round((done / total) * 100),
    complete: done === total,
  };
}

// ---------------------------------------------------------------------------
// Revenue attribution
// ---------------------------------------------------------------------------

export interface ConversionInput {
  name: string;
  count: number;
  /** Value per conversion; ignored when totalValue is provided. */
  valuePerConversion?: number;
  /** GA4-reported total value for these conversions. */
  totalValue?: number;
  /** 0..1 lead-quality weight (e.g. qualified-lead rate). Default 1. */
  leadQuality?: number;
}

export interface AttributionRow {
  name: string;
  count: number;
  grossValue: number;
  weightedValue: number;
}

export function attributeRevenue(conversions: ConversionInput[]): {
  rows: AttributionRow[];
  totalGrossValue: number;
  totalWeightedValue: number;
  totalConversions: number;
} {
  const rows = conversions.map((c) => {
    const gross = c.totalValue ?? c.count * (c.valuePerConversion ?? 0);
    const quality = Math.min(1, Math.max(0, c.leadQuality ?? 1));
    return {
      name: c.name,
      count: c.count,
      grossValue: round2(gross),
      weightedValue: round2(gross * quality),
    };
  });
  return {
    rows,
    totalGrossValue: round2(rows.reduce((sum, r) => sum + r.grossValue, 0)),
    totalWeightedValue: round2(
      rows.reduce((sum, r) => sum + r.weightedValue, 0),
    ),
    totalConversions: rows.reduce((sum, r) => sum + r.count, 0),
  };
}

/** Revenue per organic session, the quick "is SEO paying" number. */
export function revenuePerSession(
  weightedValue: number,
  organicSessions: number,
): number | null {
  if (organicSessions <= 0) return null;
  return round2(weightedValue / organicSessions);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

// ---------------------------------------------------------------------------
// SERP volatility annotations
// ---------------------------------------------------------------------------

export interface VolatilityAnnotation {
  date: string; // ISO date
  note: string;
  affectedKeywords: string[];
  source?: string; // e.g. "Google core update", "client site change"
}

export function annotationsForKeyword(
  annotations: VolatilityAnnotation[],
  keyword: string,
): VolatilityAnnotation[] {
  const wanted = keyword.toLowerCase();
  return sort(
    annotations.filter((a) =>
      a.affectedKeywords.some((k) => k.toLowerCase() === wanted),
    ),
    (a, b) => a.date.localeCompare(b.date),
  );
}

export function annotationsInRange(
  annotations: VolatilityAnnotation[],
  from: string,
  to: string,
): VolatilityAnnotation[] {
  return sort(
    annotations.filter((a) => a.date >= from && a.date <= to),
    (a, b) => a.date.localeCompare(b.date),
  );
}

export function formatAnnotation(a: VolatilityAnnotation): string {
  const scope = a.affectedKeywords.length
    ? ` [${a.affectedKeywords.join(", ")}]`
    : "";
  const source = a.source ? ` (${a.source})` : "";
  return `${a.date}${source}: ${a.note}${scope}`;
}

// ---------------------------------------------------------------------------
// Brand monitoring queries + typosquat variants
// ---------------------------------------------------------------------------

export interface BrandMonitoringQueries {
  mentions: string[];
  reviews: string[];
  typosquatDomains: string[];
}

export function generateBrandQueries(
  brandName: string,
  domain?: string,
): BrandMonitoringQueries {
  const brand = brandName.trim();
  const quoted = `"${brand}"`;
  const mentions = [
    quoted,
    `${quoted} -site:${domain ?? ""}`.trim(),
    `${brand} review`,
    `${brand} scam`,
    `${brand} complaints`,
    `${brand} alternative`,
  ].filter((q) => !q.endsWith("-site:"));
  const reviews = [
    `${quoted} reviews`,
    `${brand} google reviews`,
    `${brand} trustpilot`,
    `${brand} yelp`,
    `${brand} bbb`,
  ];
  return {
    mentions: [...new Set(mentions)],
    reviews: [...new Set(reviews)],
    typosquatDomains: domain ? typoDomains(domain) : [],
  };
}

/**
 * Likely typosquat domains for a brand domain: one-letter omissions,
 * duplications, adjacent transpositions, hyphen insertion, and common TLD
 * swaps. The original domain is never included; output is deduped + sorted.
 */
export function typoDomains(domain: string): string[] {
  const clean = domain
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split("/")[0];
  const dot = clean.lastIndexOf(".");
  if (dot <= 0) return [];
  const name = clean.slice(0, dot);
  const tld = clean.slice(dot + 1);

  const variants = new Set<string>();
  const add = (n: string, t: string = tld) => {
    if (n && n !== name) variants.add(`${n}.${t}`);
    else if (n === name && t !== tld) variants.add(`${n}.${t}`);
  };

  for (let i = 0; i < name.length; i++) {
    add(name.slice(0, i) + name.slice(i + 1)); // omission
    add(name.slice(0, i + 1) + name[i] + name.slice(i + 1)); // duplication
    if (i < name.length - 1) {
      // adjacent transposition
      add(name.slice(0, i) + name[i + 1] + name[i] + name.slice(i + 2));
      // hyphen insertion between characters (skip next to existing hyphen)
      if (name[i] !== "-" && name[i + 1] !== "-") {
        add(`${name.slice(0, i + 1)}-${name.slice(i + 1)}`);
      }
    }
  }
  // Common lookalike substitutions.
  const swaps: [RegExp, string][] = [
    [/o/g, "0"],
    [/l/g, "1"],
    [/i/g, "1"],
    [/m/g, "rn"],
    [/rn/g, "m"],
  ];
  for (const [re, replacement] of swaps) {
    if (re.test(name)) add(name.replace(re, replacement));
  }
  // TLD swaps.
  for (const other of ["com", "net", "org", "co", "io", "us"]) {
    if (other !== tld) add(name, other);
  }

  variants.delete(clean);
  return sortBy([...variants], identity());
}
