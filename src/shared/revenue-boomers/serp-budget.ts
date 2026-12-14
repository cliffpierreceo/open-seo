import { z } from "zod";

/**
 * SERP provider budget guardrails (pure).
 *
 * DataForSEO is the primary SERP provider; Serper is the fallback when
 * DataForSEO is not configured or the client's monthly budget is spent.
 * Prices below are the researched list prices — verify before relying on
 * them for billing; they are for guardrails and estimates, not invoicing.
 */

export type SerpProviderId = "dataforseo" | "serper";

export const SERP_PRICING = {
  dataforseo: {
    /** Standard (queued) SERP task, USD per SERP. */
    standardPerSerpUsd: 0.0006,
    /** Live SERP request, USD per SERP. */
    livePerSerpUsd: 0.002,
    /** "People Also Ask" expansion click, USD each. */
    paaClickUsd: 0.00015,
  },
  serper: {
    /** USD per SERP after free credits ($1 / 1,000). */
    perSerpUsd: 0.001,
    /** Free SERPs included before paid pricing applies. */
    freeCredits: 2500,
  },
} as const;

/** Default SERP cache lifetime: reuse a cached SERP for 12 hours. */
export const SERP_CACHE_TTL_HOURS = 12;

function roundUsd(amount: number): number {
  return Math.round(amount * 1_000_000) / 1_000_000;
}

export type SerpCostEstimate = {
  provider: SerpProviderId;
  serpCount: number;
  paaClicks: number;
  /** SERPs covered by free credits (Serper only, else 0). */
  freeSerpsApplied: number;
  totalUsd: number;
};

export function estimateSerpCost(input: {
  provider: SerpProviderId;
  serpCount: number;
  paaClicks?: number;
  /** DataForSEO only; default "standard". */
  mode?: "standard" | "live";
  /** Serper only; free credits remaining. Default: full free allowance. */
  serperFreeCreditsRemaining?: number;
}): SerpCostEstimate {
  const serpCount = Math.max(0, Math.floor(input.serpCount));
  const paaClicks = Math.max(0, Math.floor(input.paaClicks ?? 0));
  if (input.provider === "dataforseo") {
    const perSerp =
      input.mode === "live"
        ? SERP_PRICING.dataforseo.livePerSerpUsd
        : SERP_PRICING.dataforseo.standardPerSerpUsd;
    return {
      provider: "dataforseo",
      serpCount,
      paaClicks,
      freeSerpsApplied: 0,
      totalUsd: roundUsd(
        serpCount * perSerp + paaClicks * SERP_PRICING.dataforseo.paaClickUsd,
      ),
    };
  }
  const freeRemaining = Math.max(
    0,
    Math.floor(
      input.serperFreeCreditsRemaining ?? SERP_PRICING.serper.freeCredits,
    ),
  );
  const freeSerpsApplied = Math.min(serpCount, freeRemaining);
  // Serper has no separate PAA-click charge in this model; PAA data rides
  // along with the SERP response.
  return {
    provider: "serper",
    serpCount,
    paaClicks,
    freeSerpsApplied,
    totalUsd: roundUsd(
      (serpCount - freeSerpsApplied) * SERP_PRICING.serper.perSerpUsd,
    ),
  };
}

// ---------------------------------------------------------------------------
// Spend tracking + monthly cap
// ---------------------------------------------------------------------------

export const serpSpendEntrySchema = z.object({
  clientId: z.string().min(1),
  provider: z.enum(["dataforseo", "serper"]),
  amountUsd: z.number().nonnegative(),
  /** ISO timestamp of the spend. */
  occurredAt: z.string().min(1),
  serpCount: z.number().int().nonnegative().optional(),
  note: z.string().optional(),
});

export type SerpSpendEntry = z.infer<typeof serpSpendEntrySchema>;

/** "2026-12" bucket for a date/timestamp, in UTC. */
export function monthKey(date: Date | string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function spendInMonth(
  entries: SerpSpendEntry[],
  clientId: string,
  month: string,
): number {
  return roundUsd(
    entries
      .filter(
        (e) => e.clientId === clientId && monthKey(e.occurredAt) === month,
      )
      .reduce((sum, e) => sum + e.amountUsd, 0),
  );
}

export type SpendAlertLevel =
  | "none"
  | "half"
  | "warning"
  | "critical"
  | "exceeded";

/** Alert level for a budget utilization ratio (spent / cap). */
export function spendAlertLevel(utilization: number): SpendAlertLevel {
  if (utilization >= 1) return "exceeded";
  if (utilization >= 0.9) return "critical";
  if (utilization >= 0.75) return "warning";
  if (utilization >= 0.5) return "half";
  return "none";
}

export type BudgetCheck = {
  allowed: boolean;
  month: string;
  monthlyCapUsd: number;
  spentUsd: number;
  estimatedCostUsd: number;
  projectedUsd: number;
  remainingUsd: number;
  /** Projected spend / cap. Infinity when cap is 0 and cost > 0. */
  utilization: number;
  alertLevel: SpendAlertLevel;
  reason: string;
};

/**
 * Check a planned run against the client's monthly cap before spending.
 * A cap of 0 means "no paid SERP spend" — only a $0 estimate is allowed.
 */
export function checkBudget(input: {
  entries: SerpSpendEntry[];
  clientId: string;
  monthlyCapUsd: number;
  estimatedCostUsd: number;
  now?: Date;
}): BudgetCheck {
  const now = input.now ?? new Date();
  const month = monthKey(now);
  const spentUsd = spendInMonth(input.entries, input.clientId, month);
  const estimatedCostUsd = roundUsd(Math.max(0, input.estimatedCostUsd));
  const projectedUsd = roundUsd(spentUsd + estimatedCostUsd);
  const cap = Math.max(0, input.monthlyCapUsd);
  const utilization =
    cap === 0 ? (projectedUsd > 0 ? Infinity : 0) : projectedUsd / cap;
  const allowed = projectedUsd <= cap;
  return {
    allowed,
    month,
    monthlyCapUsd: cap,
    spentUsd,
    estimatedCostUsd,
    projectedUsd,
    remainingUsd: roundUsd(Math.max(0, cap - spentUsd)),
    utilization,
    alertLevel: spendAlertLevel(utilization),
    reason: allowed
      ? `Within ${month} cap: $${projectedUsd} of $${cap}`
      : `Would exceed ${month} cap: $${projectedUsd} projected vs $${cap} cap`,
  };
}

// ---------------------------------------------------------------------------
// Cache TTL decision
// ---------------------------------------------------------------------------

export type CacheDecision = {
  useCache: boolean;
  ageHours: number | null;
  expiresAt: string | null;
  reason: string;
};

export function serpCacheDecision(input: {
  cachedAt: string | null;
  now?: Date;
  ttlHours?: number;
}): CacheDecision {
  const ttlHours = input.ttlHours ?? SERP_CACHE_TTL_HOURS;
  if (!input.cachedAt) {
    return {
      useCache: false,
      ageHours: null,
      expiresAt: null,
      reason: "No cached SERP",
    };
  }
  const cachedMs = Date.parse(input.cachedAt);
  if (Number.isNaN(cachedMs)) {
    return {
      useCache: false,
      ageHours: null,
      expiresAt: null,
      reason: "Cached timestamp unparseable",
    };
  }
  const nowMs = (input.now ?? new Date()).getTime();
  const ageHours = (nowMs - cachedMs) / 3_600_000;
  const expiresAt = new Date(cachedMs + ttlHours * 3_600_000).toISOString();
  const useCache = ageHours < ttlHours;
  return {
    useCache,
    ageHours: Math.round(ageHours * 100) / 100,
    expiresAt,
    reason: useCache
      ? `Cached SERP is ${ageHours.toFixed(1)}h old (< ${ttlHours}h TTL)`
      : `Cached SERP is ${ageHours.toFixed(1)}h old (>= ${ttlHours}h TTL)`,
  };
}

// ---------------------------------------------------------------------------
// Provider selection
// ---------------------------------------------------------------------------

export type ProviderSelection = {
  provider: SerpProviderId | null;
  reason: string;
};

/**
 * DataForSEO first; Serper only when DataForSEO is not configured or the
 * budget check for the DataForSEO run fails. Returns null when nothing can
 * run — the caller should surface the reason, not spend anyway.
 */
export function selectSerpProvider(input: {
  dataForSeoConfigured: boolean;
  serperConfigured: boolean;
  /** Budget check for the planned DataForSEO run, if already computed. */
  dataForSeoBudget?: BudgetCheck;
  /** Budget check for the planned Serper run, if already computed. */
  serperBudget?: BudgetCheck;
}): ProviderSelection {
  if (input.dataForSeoConfigured) {
    if (!input.dataForSeoBudget || input.dataForSeoBudget.allowed) {
      return {
        provider: "dataforseo",
        reason: "DataForSEO configured and within budget",
      };
    }
    if (
      input.serperConfigured &&
      (!input.serperBudget || input.serperBudget.allowed)
    ) {
      return {
        provider: "serper",
        reason: `DataForSEO over budget (${input.dataForSeoBudget.reason}); falling back to Serper`,
      };
    }
    return {
      provider: null,
      reason: `DataForSEO over budget (${input.dataForSeoBudget.reason}) and no usable Serper fallback`,
    };
  }
  if (input.serperConfigured) {
    if (input.serperBudget && !input.serperBudget.allowed) {
      return {
        provider: null,
        reason: `DataForSEO not configured and Serper over budget (${input.serperBudget.reason})`,
      };
    }
    return {
      provider: "serper",
      reason: "DataForSEO not configured; using Serper",
    };
  }
  return { provider: null, reason: "No SERP provider configured" };
}
