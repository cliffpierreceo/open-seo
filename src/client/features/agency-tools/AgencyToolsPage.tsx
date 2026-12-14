import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  PageFrame,
  PageHead,
  Panel,
  PanelHead,
} from "@/client/components/optic";
import {
  getAgencyToolsStatus,
  mineAgencyQuestions,
} from "@/serverFunctions/agencyTools";
import { DIRECTORY_SEED } from "@/shared/revenue-boomers/directories";
import { PR_CHANNELS } from "@/shared/revenue-boomers/pr-channels";
import { trafficPotential } from "@/shared/revenue-boomers/traffic-potential";

/**
 * Revenue Boomers agency tools: Question Miner, traffic-potential model,
 * master directory checklist, and PR channels. Pure logic lives in
 * src/shared/revenue-boomers/; provider keys stay server-side and every
 * provider is optional (not-configured states, never a hard failure).
 */
export function AgencyToolsPage({ projectId }: { projectId: string }) {
  const status = useQuery({
    queryKey: ["agency-tools-status", projectId],
    queryFn: () => getAgencyToolsStatus({ data: { projectId } }),
  });

  return (
    <PageFrame
      head={
        <PageHead
          title="Agency Tools"
          description="Question Miner, traffic potential, directories, and PR — the Revenue Boomers workflow layer."
        />
      }
    >
      <div className="flex flex-col gap-4">
        <Panel>
          <PanelHead title="Data providers" />
          {status.isLoading ? (
            <p className="text-sm opacity-70">Checking providers…</p>
          ) : status.data ? (
            <ul className="flex flex-wrap gap-2 text-sm">
              {(
                [
                  ["DataForSEO", status.data.dataForSeo],
                  ["Serper (PAA fallback)", status.data.serper],
                  ["Open PageRank", status.data.openPageRank],
                  ["Bing Webmaster", status.data.bingWebmaster],
                  ["Keywords Everywhere", status.data.keywordsEverywhere],
                  ["Firecrawl (scrape/map/crawl)", status.data.firecrawl],
                  ["PageSpeed + CrUX (free Google key)", status.data.googlePsi],
                  ["Common Crawl (free, no key)", status.data.commonCrawl],
                  ["Wayback Machine (free, no key)", status.data.wayback],
                  ["FreeLLM (free LLM)", status.data.freellm],
                  ["Jev decisions (TypeSafe)", status.data.jev],
                  ["Groq (fast LLM)", status.data.groq],
                  ["OpenRouter Ergo-only", status.data.openRouter],
                  [
                    "OpenRouter shared (Claude + free)",
                    status.data.openRouterShared,
                  ],
                ] as const
              ).map(([label, on]) => (
                <li
                  key={label}
                  className="rounded-full border px-3 py-1"
                  title={
                    on
                      ? "Configured"
                      : "Not configured — set the env var in Coolify to enable"
                  }
                >
                  {label}: {on ? "on" : "off"}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm opacity-70">Provider status unavailable.</p>
          )}
        </Panel>

        <QuestionMinerPanel projectId={projectId} />
        <TrafficPanel />
        <DirectoriesPanel />
        <PrPanel />
      </div>
    </PageFrame>
  );
}

function QuestionMinerPanel({ projectId }: { projectId: string }) {
  const [seedsText, setSeedsText] = useState("");
  const mine = useMutation({
    mutationFn: (seeds: string[]) =>
      mineAgencyQuestions({
        data: {
          projectId,
          seeds,
          provider: "auto",
          queue: "live",
          peopleAlsoAskClickDepth: 2,
          existingPages: [],
        },
      }),
  });
  const seeds = seedsText
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 25);

  return (
    <Panel>
      <PanelHead title="Question Miner (People Also Ask)" />
      <p className="mb-3 text-sm opacity-80">
        One seed keyword per line (max 25). Pulls recursive People Also Ask via
        DataForSEO (Serper fallback), clusters similar questions into one
        article each, and exports a content brief per cluster.
      </p>
      <textarea
        className="w-full rounded-md border bg-transparent p-2 text-sm"
        rows={4}
        placeholder={"seo services for electricians\nlocal seo cost"}
        value={seedsText}
        onChange={(e) => setSeedsText(e.target.value)}
      />
      <button
        type="button"
        className="mt-2 rounded-md border px-4 py-2 text-sm font-medium disabled:opacity-50"
        disabled={seeds.length === 0 || mine.isPending}
        onClick={() => mine.mutate(seeds)}
      >
        {mine.isPending ? "Mining…" : `Mine ${seeds.length || ""} seed(s)`}
      </button>
      {mine.isError ? (
        <p className="mt-3 text-sm">Mining failed — check provider keys.</p>
      ) : null}
      {mine.data && !mine.data.configured ? (
        <p className="mt-3 text-sm">
          No provider configured yet ({mine.data.reason}) Estimated cost for
          this run once configured: ${mine.data.estimatedCostUsd.toFixed(4)}.
        </p>
      ) : null}
      {mine.data?.configured ? (
        <div className="mt-4 flex flex-col gap-4">
          <p className="text-sm opacity-80">
            {mine.data.questionCount} questions via {mine.data.provider}, est. $
            {mine.data.estimatedCostUsd.toFixed(4)}.
          </p>
          {mine.data.clusters.map((cluster) => (
            <article
              key={cluster.pillar.question}
              className="rounded-md border p-3"
            >
              <h3 className="font-medium">{cluster.pillar.question}</h3>
              <p className="text-sm opacity-80">
                {cluster.cannibalization.status === "already-targeted"
                  ? `Already targeted — refresh ${cluster.cannibalization.matchedUrl ?? "existing page"} instead of publishing new.`
                  : "New article opportunity."}
              </p>
              <ul className="mt-2 list-disc pl-5 text-sm">
                {cluster.subQuestions.map((q) => (
                  <li key={q.question}>{q.question}</li>
                ))}
              </ul>
              <details className="mt-2">
                <summary className="cursor-pointer text-sm font-medium">
                  Content brief (markdown)
                </summary>
                <pre className="mt-2 overflow-x-auto whitespace-pre-wrap rounded-md border p-2 text-xs">
                  {cluster.briefMarkdown}
                </pre>
              </details>
            </article>
          ))}
        </div>
      ) : null}
    </Panel>
  );
}

const fmt = (n: number) => Math.round(n).toLocaleString();

function TrafficPanel() {
  const [volume, setVolume] = useState(10000);
  const [position, setPosition] = useState(3);
  const [aiOverview, setAiOverview] = useState(false);
  const result = useMemo(
    () =>
      trafficPotential({
        monthlyVolume: Math.max(0, volume || 0),
        position: Math.max(1, position || 1),
        curve: aiOverview ? "aiOverview" : "blended",
      }),
    [volume, position, aiOverview],
  );

  return (
    <Panel>
      <PanelHead title="Traffic potential" />
      <p className="mb-3 text-sm opacity-80">
        Search volume × CTR by position, shown as a range across studies — never
        a point promise.
      </p>
      <div className="flex flex-wrap items-end gap-3 text-sm">
        <label className="flex flex-col gap-1">
          Monthly volume
          <input
            type="number"
            className="rounded-md border bg-transparent p-2"
            value={volume}
            onChange={(e) => setVolume(Number(e.target.value))}
          />
        </label>
        <label className="flex flex-col gap-1">
          Position
          <input
            type="number"
            min={1}
            className="rounded-md border bg-transparent p-2"
            value={position}
            onChange={(e) => setPosition(Number(e.target.value))}
          />
        </label>
        <label className="flex items-center gap-2 pb-2">
          <input
            type="checkbox"
            checked={aiOverview}
            onChange={(e) => setAiOverview(e.target.checked)}
          />
          AI Overview present
        </label>
      </div>
      <p className="mt-3 text-sm">
        Expected CTR {result.ctrPercent.expected.toFixed(1)}% (
        {result.ctrPercent.low.toFixed(1)}–{result.ctrPercent.high.toFixed(1)}
        %) → about {fmt(result.clicksPerMonth.expected)} clicks/mo (
        {fmt(result.clicksPerMonth.low)}–{fmt(result.clicksPerMonth.high)}).
      </p>
    </Panel>
  );
}

function DirectoriesPanel() {
  const [tier, setTier] = useState<0 | 1 | 2>(0);
  const [claimed, setClaimed] = useState<Record<string, boolean>>({});
  const rows = DIRECTORY_SEED.filter((d) => d.tier === tier);

  return (
    <Panel>
      <PanelHead title="Every business should be on" />
      <div className="mb-3 flex gap-2 text-sm">
        {([0, 1, 2] as const).map((t) => (
          <button
            key={t}
            type="button"
            className={`rounded-md border px-3 py-1 ${tier === t ? "font-semibold" : "opacity-70"}`}
            onClick={() => setTier(t)}
          >
            Tier {t}
            {t === 0
              ? " (every business)"
              : t === 1
                ? " (local)"
                : " (authority)"}
          </button>
        ))}
      </div>
      <ul className="flex flex-col gap-1 text-sm">
        {rows.map((d) => (
          <li key={d.id} className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={Boolean(claimed[d.id])}
              onChange={(e) =>
                setClaimed((prev) => ({ ...prev, [d.id]: e.target.checked }))
              }
            />
            <a
              className="underline"
              href={d.claimUrl}
              target="_blank"
              rel="noreferrer"
            >
              {d.name}
            </a>
            <span className="opacity-60">
              {d.category} · {d.cost}
              {d.localOnly ? " · local" : ""}
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs opacity-60">
        Checklist state is local to this page for now; persistent claim tracking
        lands with the pipeline database.
      </p>
    </Panel>
  );
}

function PrPanel() {
  return (
    <Panel>
      <PanelHead title="PR channels" />
      <ul className="flex flex-col gap-2 text-sm">
        {PR_CHANNELS.map((c) => (
          <li key={c.id}>
            {c.url ? (
              <a
                className="font-medium underline"
                href={c.url}
                target="_blank"
                rel="noreferrer"
              >
                {c.name}
              </a>
            ) : (
              <span className="font-medium">{c.name}</span>
            )}{" "}
            <span className="opacity-70">
              {c.kind} · {c.priceNote} (as of {c.priceAsOf}, recheck by{" "}
              {c.recheckBy}) — {c.bestFor}
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
