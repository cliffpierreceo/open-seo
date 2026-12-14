// Pure, client-safe white-label reporting for Revenue Boomers: markdown +
// self-contained HTML client reports, an alert rules engine over snapshots,
// and a plain-text scheduled digest. All user strings are
// escaped before they land in HTML.
import { sort } from "remeda";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeMarkdownCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

// ---------------------------------------------------------------------------
// Client report
// ---------------------------------------------------------------------------

export interface ReportRanking {
  keyword: string;
  position: number | null;
  previousPosition?: number | null;
  url?: string;
  searchVolume?: number;
}

export interface ClientReportInput {
  clientName: string;
  /** e.g. "November 2026" or "2026-11-01 to 2026-11-30". */
  period: string;
  preparedBy?: string;
  rankings: ReportRanking[];
  trafficPotentialVsActual?: {
    potentialClicks: number;
    actualClicks: number;
  };
  workLog: {
    articlesPublished: { title: string; url?: string }[];
    linksPlaced: { sourceUrl: string; targetUrl?: string }[];
    linksLost: { sourceUrl: string; targetUrl?: string }[];
    citationsClaimed: { directory: string; url?: string }[];
  };
  nextActions: string[];
  competitorChanges: { competitor: string; change: string }[];
}

function positionDelta(r: ReportRanking): string {
  if (r.position === null) return "not ranking";
  if (r.previousPosition === undefined || r.previousPosition === null) {
    return "new";
  }
  const delta = r.previousPosition - r.position;
  if (delta > 0) return `up ${delta}`;
  if (delta < 0) return `down ${Math.abs(delta)}`;
  return "no change";
}

function trafficCapturePct(input: ClientReportInput): number | null {
  const t = input.trafficPotentialVsActual;
  if (!t || t.potentialClicks <= 0) return null;
  return Math.round((t.actualClicks / t.potentialClicks) * 1000) / 10;
}

export function buildClientReportMarkdown(input: ClientReportInput): string {
  const lines: string[] = [];
  lines.push(`# SEO Report — ${input.clientName}`);
  lines.push("");
  lines.push(`Period: ${input.period}`);
  if (input.preparedBy) lines.push(`Prepared by: ${input.preparedBy}`);
  lines.push("");

  lines.push("## Rankings");
  lines.push("");
  if (input.rankings.length === 0) {
    lines.push("No tracked keywords this period.");
  } else {
    lines.push("| Keyword | Position | Change | Volume |");
    lines.push("| --- | --- | --- | --- |");
    for (const r of input.rankings) {
      lines.push(
        `| ${escapeMarkdownCell(r.keyword)} | ${r.position ?? "—"} | ${positionDelta(r)} | ${r.searchVolume ?? "—"} |`,
      );
    }
  }
  lines.push("");

  const capture = trafficCapturePct(input);
  if (input.trafficPotentialVsActual && capture !== null) {
    const t = input.trafficPotentialVsActual;
    lines.push("## Traffic potential vs actual");
    lines.push("");
    lines.push(
      `Potential clicks: ${t.potentialClicks}. Actual clicks: ${t.actualClicks} (${capture}% captured).`,
    );
    lines.push("");
  }

  lines.push("## Work completed");
  lines.push("");
  lines.push(
    `### Articles published (${input.workLog.articlesPublished.length})`,
  );
  for (const a of input.workLog.articlesPublished) {
    lines.push(a.url ? `- [${a.title}](${a.url})` : `- ${a.title}`);
  }
  lines.push("");
  lines.push(`### Links placed (${input.workLog.linksPlaced.length})`);
  for (const l of input.workLog.linksPlaced) {
    lines.push(
      l.targetUrl ? `- ${l.sourceUrl} -> ${l.targetUrl}` : `- ${l.sourceUrl}`,
    );
  }
  lines.push("");
  lines.push(`### Links lost (${input.workLog.linksLost.length})`);
  for (const l of input.workLog.linksLost) {
    lines.push(
      l.targetUrl ? `- ${l.sourceUrl} -> ${l.targetUrl}` : `- ${l.sourceUrl}`,
    );
  }
  lines.push("");
  lines.push(
    `### Citations claimed (${input.workLog.citationsClaimed.length})`,
  );
  for (const c of input.workLog.citationsClaimed) {
    lines.push(c.url ? `- [${c.directory}](${c.url})` : `- ${c.directory}`);
  }
  lines.push("");

  lines.push("## Competitor changes");
  lines.push("");
  if (input.competitorChanges.length === 0) lines.push("None observed.");
  for (const c of input.competitorChanges) {
    lines.push(`- **${c.competitor}**: ${c.change}`);
  }
  lines.push("");

  lines.push("## Next actions");
  lines.push("");
  if (input.nextActions.length === 0) lines.push("None scheduled.");
  for (const action of input.nextActions) lines.push(`- ${action}`);
  lines.push("");

  return lines.join("\n");
}

export function buildClientReportHtml(input: ClientReportInput): string {
  const e = escapeHtml;
  const capture = trafficCapturePct(input);
  const t = input.trafficPotentialVsActual;

  const rankingRows = input.rankings
    .map(
      (r) =>
        `<tr><td>${e(r.keyword)}</td><td>${r.position ?? "—"}</td><td>${e(positionDelta(r))}</td><td>${r.searchVolume ?? "—"}</td></tr>`,
    )
    .join("\n");

  // oxlint-disable-next-line unicorn/consistent-function-scoping -- local readability helper
  const list = (items: string[]) =>
    items.length
      ? `<ul>${items.map((i) => `<li>${i}</li>`).join("")}</ul>`
      : "<p>None.</p>";

  const linkOrText = (label: string, url?: string) =>
    url ? `<a href="${e(url)}">${e(label)}</a>` : e(label);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>SEO Report — ${e(input.clientName)}</title>
<style>
body{font-family:system-ui,-apple-system,sans-serif;margin:2rem auto;max-width:820px;padding:0 1rem;color:#1a1a1a;line-height:1.5}
h1{font-size:1.6rem}h2{font-size:1.2rem;margin-top:2rem;border-bottom:2px solid #e5e5e5;padding-bottom:.3rem}
h3{font-size:1rem;margin-top:1.2rem}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #ddd;padding:.4rem .6rem;text-align:left}
th{background:#f5f5f5}.meta{color:#555}
</style>
</head>
<body>
<h1>SEO Report — ${e(input.clientName)}</h1>
<p class="meta">Period: ${e(input.period)}${input.preparedBy ? `<br>Prepared by: ${e(input.preparedBy)}` : ""}</p>
<h2>Rankings</h2>
${
  input.rankings.length
    ? `<table><thead><tr><th>Keyword</th><th>Position</th><th>Change</th><th>Volume</th></tr></thead><tbody>\n${rankingRows}\n</tbody></table>`
    : "<p>No tracked keywords this period.</p>"
}
${
  t && capture !== null
    ? `<h2>Traffic potential vs actual</h2>\n<p>Potential clicks: ${t.potentialClicks}. Actual clicks: ${t.actualClicks} (${capture}% captured).</p>`
    : ""
}
<h2>Work completed</h2>
<h3>Articles published (${input.workLog.articlesPublished.length})</h3>
${list(input.workLog.articlesPublished.map((a) => linkOrText(a.title, a.url)))}
<h3>Links placed (${input.workLog.linksPlaced.length})</h3>
${list(input.workLog.linksPlaced.map((l) => e(l.targetUrl ? `${l.sourceUrl} -> ${l.targetUrl}` : l.sourceUrl)))}
<h3>Links lost (${input.workLog.linksLost.length})</h3>
${list(input.workLog.linksLost.map((l) => e(l.targetUrl ? `${l.sourceUrl} -> ${l.targetUrl}` : l.sourceUrl)))}
<h3>Citations claimed (${input.workLog.citationsClaimed.length})</h3>
${list(input.workLog.citationsClaimed.map((c) => linkOrText(c.directory, c.url)))}
<h2>Competitor changes</h2>
${list(input.competitorChanges.map((c) => `<strong>${e(c.competitor)}</strong>: ${e(c.change)}`))}
<h2>Next actions</h2>
${list(input.nextActions.map((a) => e(a)))}
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// Alert rules engine
// ---------------------------------------------------------------------------

export type AlertSeverity = "critical" | "warning" | "info";

export interface Alert {
  rule: string;
  severity: AlertSeverity;
  message: string;
  /** Stable key so the same condition does not re-alert every run. */
  dedupeKey: string;
}

export interface AlertSnapshot {
  clientName?: string;
  rankings?: {
    keyword: string;
    previousPosition: number | null;
    currentPosition: number | null;
  }[];
  traffic?: { previousClicks: number; currentClicks: number };
  indexedPages?: { previous: number; current: number };
  lostIndexUrls?: string[];
  placements?: {
    sourceUrl: string;
    previousStatus: "live" | "lost" | "unknown";
    currentStatus: "live" | "lost" | "unknown";
  }[];
  spend?: { amount: number; currency?: string };
  sslExpiryDays?: number;
  domainExpiryDays?: number;
}

export interface AlertThresholds {
  /** Positions lost (e.g. 3 -> 9 = 6) that trigger a rank-drop alert. */
  rankDropPositions?: number;
  /** Percent traffic drop that triggers an alert (e.g. 20 = 20%). */
  trafficDropPct?: number;
  /** Indexed-page count drop that triggers an alert. */
  indexLossCount?: number;
  spendThreshold?: number;
  sslExpiryWarnDays?: number;
  domainExpiryWarnDays?: number;
}

const DEFAULT_THRESHOLDS: Required<AlertThresholds> = {
  rankDropPositions: 5,
  trafficDropPct: 20,
  indexLossCount: 1,
  spendThreshold: Number.POSITIVE_INFINITY,
  sslExpiryWarnDays: 14,
  domainExpiryWarnDays: 30,
};

export function evaluateAlerts(
  snapshot: AlertSnapshot,
  thresholds: AlertThresholds = {},
): Alert[] {
  const t = { ...DEFAULT_THRESHOLDS, ...thresholds };
  const who = snapshot.clientName ? `${snapshot.clientName}: ` : "";
  const alerts: Alert[] = [];
  const seen = new Set<string>();
  const push = (alert: Alert) => {
    if (seen.has(alert.dedupeKey)) return;
    seen.add(alert.dedupeKey);
    alerts.push(alert);
  };

  for (const r of snapshot.rankings ?? []) {
    if (r.previousPosition === null) continue;
    if (r.currentPosition === null) {
      push({
        rule: "rank-drop",
        severity: "critical",
        message: `${who}"${r.keyword}" dropped out of the rankings (was #${r.previousPosition}).`,
        dedupeKey: `rank-drop:${r.keyword}:out`,
      });
    } else if (r.currentPosition - r.previousPosition >= t.rankDropPositions) {
      push({
        rule: "rank-drop",
        severity: r.previousPosition <= 10 ? "critical" : "warning",
        message: `${who}"${r.keyword}" fell from #${r.previousPosition} to #${r.currentPosition}.`,
        dedupeKey: `rank-drop:${r.keyword}:${r.previousPosition}->${r.currentPosition}`,
      });
    }
  }

  if (snapshot.traffic && snapshot.traffic.previousClicks > 0) {
    const { previousClicks, currentClicks } = snapshot.traffic;
    const dropPct = ((previousClicks - currentClicks) / previousClicks) * 100;
    if (dropPct >= t.trafficDropPct) {
      push({
        rule: "traffic-drop",
        severity: dropPct >= 50 ? "critical" : "warning",
        message: `${who}Traffic down ${Math.round(dropPct)}% (${previousClicks} -> ${currentClicks} clicks).`,
        dedupeKey: `traffic-drop:${previousClicks}->${currentClicks}`,
      });
    }
  }

  if (snapshot.indexedPages) {
    const lost = snapshot.indexedPages.previous - snapshot.indexedPages.current;
    if (lost >= t.indexLossCount && lost > 0) {
      push({
        rule: "index-loss",
        severity: lost >= 10 ? "critical" : "warning",
        message: `${who}Indexed pages fell by ${lost} (${snapshot.indexedPages.previous} -> ${snapshot.indexedPages.current}).`,
        dedupeKey: `index-loss:${snapshot.indexedPages.previous}->${snapshot.indexedPages.current}`,
      });
    }
  }
  for (const url of snapshot.lostIndexUrls ?? []) {
    push({
      rule: "index-loss",
      severity: "warning",
      message: `${who}URL dropped out of the index: ${url}`,
      dedupeKey: `index-loss-url:${url}`,
    });
  }

  for (const p of snapshot.placements ?? []) {
    if (p.previousStatus === "live" && p.currentStatus === "lost") {
      push({
        rule: "placement-lost",
        severity: "warning",
        message: `${who}Link placement lost: ${p.sourceUrl}`,
        dedupeKey: `placement-lost:${p.sourceUrl}`,
      });
    }
  }

  if (snapshot.spend && snapshot.spend.amount >= t.spendThreshold) {
    push({
      rule: "spend-threshold",
      severity: "warning",
      message: `${who}Spend ${snapshot.spend.amount} ${snapshot.spend.currency ?? "USD"} reached the ${t.spendThreshold} threshold.`,
      dedupeKey: `spend-threshold:${t.spendThreshold}`,
    });
  }

  if (
    snapshot.sslExpiryDays !== undefined &&
    snapshot.sslExpiryDays <= t.sslExpiryWarnDays
  ) {
    push({
      rule: "ssl-expiry",
      severity: snapshot.sslExpiryDays <= 3 ? "critical" : "warning",
      message: `${who}SSL certificate expires in ${snapshot.sslExpiryDays} day(s).`,
      dedupeKey: `ssl-expiry:${snapshot.sslExpiryDays <= 3 ? "critical" : "warning"}`,
    });
  }
  if (
    snapshot.domainExpiryDays !== undefined &&
    snapshot.domainExpiryDays <= t.domainExpiryWarnDays
  ) {
    push({
      rule: "domain-expiry",
      severity: snapshot.domainExpiryDays <= 7 ? "critical" : "warning",
      message: `${who}Domain expires in ${snapshot.domainExpiryDays} day(s).`,
      dedupeKey: `domain-expiry:${snapshot.domainExpiryDays <= 7 ? "critical" : "warning"}`,
    });
  }

  const order: Record<AlertSeverity, number> = {
    critical: 0,
    warning: 1,
    info: 2,
  };
  return sort(alerts, (a, b) => order[a.severity] - order[b.severity]);
}

// ---------------------------------------------------------------------------
// Scheduled digest (plain text)
// ---------------------------------------------------------------------------

export function formatDigest(input: {
  title: string;
  period: string;
  report?: ClientReportInput;
  alerts?: Alert[];
}): string {
  const lines: string[] = [`${input.title} — ${input.period}`, ""];

  const alerts = input.alerts ?? [];
  lines.push(`Alerts: ${alerts.length}`);
  for (const alert of alerts) {
    lines.push(`  [${alert.severity.toUpperCase()}] ${alert.message}`);
  }
  lines.push("");

  if (input.report) {
    const r = input.report;
    const top10 = r.rankings.filter(
      (k) => k.position !== null && k.position <= 10,
    ).length;
    const improved = r.rankings.filter(
      (k) =>
        k.position !== null &&
        k.previousPosition !== null &&
        k.previousPosition !== undefined &&
        k.position < k.previousPosition,
    ).length;
    lines.push(`${r.clientName}:`);
    lines.push(
      `  Keywords tracked: ${r.rankings.length} (${top10} in top 10, ${improved} improved)`,
    );
    const capture = trafficCapturePct(r);
    if (r.trafficPotentialVsActual && capture !== null) {
      lines.push(
        `  Traffic: ${r.trafficPotentialVsActual.actualClicks} of ${r.trafficPotentialVsActual.potentialClicks} potential clicks (${capture}%)`,
      );
    }
    lines.push(
      `  Work: ${r.workLog.articlesPublished.length} articles, ${r.workLog.linksPlaced.length} links placed, ${r.workLog.linksLost.length} lost, ${r.workLog.citationsClaimed.length} citations`,
    );
    if (r.nextActions.length) {
      lines.push(`  Next: ${r.nextActions[0]}`);
    }
  }
  return lines.join("\n").trimEnd();
}
