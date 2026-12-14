# Revenue Boomers fork of OpenSEO

Decision (Cliff, 2026-12-12): fork OpenSEO as our tool for Revenue Boomers
rank tracking and website audits, instead of finishing the separate custom
audit tool from scratch.

## Upstream

- Source: https://github.com/every-app/open-seo (MIT)
- Forked locally at v0.1.35, commit e00d5d6 (2026-12-12)
- Local branch: `revenue-boomers`
- Remote `upstream` = every-app/open-seo. Sync upstream regularly; keep
  Revenue Boomers changes small and isolated so merges stay clean.
- GitHub fork: https://github.com/cliffpierreceo/open-seo (created
  2026-12-12; the fork API via the GitHub App returned 403, so Cliff forked
  in the GitHub UI). This `revenue-boomers` branch is pushed there and is
  the canonical home; `upstream` tracks every-app/open-seo for updates.

## What we keep from our own tool

- 515-keyword seed list (240 city / 55 industry / 219 blog / 1 national),
  import-ready in this folder: keywords-all-515.txt,
  keywords-tier-a-70.txt (weekly), keywords-tier-b-445.txt (rotating).
- GSC position vs live position + MISMATCH flags (custom tracker design).
- Common Crawl free backlink layer (domination-tool POC).
- Competitor set: WebFX, Thrive, Ignite Visibility, SmartSites, Victorious.
- Prospect audit -> pitch workflow for n8n bots / outreach.

## Deploy target

- Hetzner + Coolify + Pangolin, Docker Compose path:
  deploy/standalone/compose.yaml (paste into Coolify, domain -> web:80).
- Suggested domain: seo.allstarfeed.com (confirm before creating DNS/route).
- Required env: STORAGE_SECRET_KEY (random), BETTER_AUTH_URL (public https),
  DATAFORSEO_API_KEY (base64 login:password) or TREG_API_TOKEN.
- Optional env: OPENROUTER_API_KEY (in-app AI agent),
  GOOGLE_CLIENT_ID/SECRET (GSC + GA4 linking), CONTEXT_API_KEY
  (JS-rendering audits), GOOGLE_MAPS_API_KEY (local rank grids).
- First visitor creates the admin account — create it before exposing
  the install publicly.

## First run checklist

1. Create DataForSEO account (or treg) and add the key in Coolify env.
2. Deploy compose stack in Coolify, route domain via Pangolin.
3. Create admin account, create project: revenueboomers.com (US, English).
4. Connect Google Search Console.
5. Rank tracker: import Tier A 70 keywords, weekly schedule.
   Estimate ~$3-7/mo at that volume; all 515 weekly ~$15-33/mo.
6. Run site audit on revenueboomers.com; compare vs our crawler POC.
7. Run competitor domain/backlink checks (WebFX, Thrive).
8. Connect MCP (/mcp, API key) so Muse and n8n bots can call audits,
   rank history, and backlinks directly.

## Customizations to build on this fork (in order)

1. Revenue Boomers branding/report template for prospect audits.
2. Seed-list import + tier scheduling presets (A weekly, B rotating).
3. GSC-vs-live mismatch view from the custom tracker.
4. Common Crawl backlink gap as a free-data supplement.
5. n8n webhook: audit a prospect domain -> report link for outreach.

## Agency toolkit (built 2026-12-14)

Cliff approved the full A-list from the open-source/free SEO tool sweep
("add everything you suggested"). Built as isolated modules so upstream
merges stay clean: pure logic in `src/shared/revenue-boomers/`, provider
clients in `src/server/features/revenue-boomers/`, one UI page
(Agency Tools, `/p/$projectId/agency-tools`) + server functions.
No new npm dependencies. 150 unit tests pass; `pnpm build` (vite + tsc),
oxlint, prettier, and knip are clean on the new code.

What exists now:

1. **Question Miner** — recursive People Also Ask via DataForSEO
   `people_also_ask_click_depth` 1–4 (verified 2026-12-14 on
   dataforseo.com: +$0.00015/click, refunded if fewer clicks; standard
   queue $0.0006/SERP, live $0.002) with Serper fallback
   (`peopleAlsoAsk`/`relatedSearches`), autocomplete alphabet-soup and
   Reddit/Quora `site:` query generation (queries only, no scraping),
   token-similarity + SERP-overlap clustering (similar questions = one
   article, sub-questions as H2/FAQ), anti-cannibalization check vs
   existing pages/GSC map, markdown content-brief export, cost estimator.
2. **Traffic-potential model** — volume × CTR(position) with clean /
   blended / AI-Overview / AWR curves, layout factors, fractional-position
   interpolation, expected-clicks and revenue ranges (never point
   promises), opportunity ranking, GSC CTR calibration.
3. **GSC content intelligence** — decay, cannibalization, striking
   distance, CTR gaps, scored refresh queue, internal-link
   recommendations (orphans, hub→money-page suggestions).
4. **Link-building / PR workspace** — prospect pipeline model + scoring
   (relevance, Open PageRank, traffic, fee, link policy), placement
   live/lost evaluation, backlink snapshot diff (new/lost/anchor/rel),
   guest-post prospecting operators, guest-post seed sources with
   provenance/recheck dates (RankAim 42 sites rechecked 2026-12-04;
   Peplio 30/237 still open 2026-11-14; Happierleads 164 sites
   2026-11-14 — re-verify before pitching, lists decay fast).
5. **Master directory / NAP database** — Tier 0/1/2 "every business
   should be on" seed list with claim URLs, claim tracking types, NAP
   normalization + consistency checker with prioritized fix list.
6. **Competitor Watch** — sitemap/RSS parsers + new-page diff, text
   change detection, competitor snapshot diff with alert-worthy changes,
   ad-library URL builders (Meta/Google/LinkedIn/TikTok).
7. **PR workspace data** — HARO/Featured, Source of Sources,
   MentionMatch, Qwoted, podcast channels with date-stamped prices and
   recheck dates, listicle prospecting queries, journalist DIY DB types.
8. **Free-data hooks** — Open PageRank client (base URL configurable;
   verify current endpoint before use — it moved in 2026), Bing
   Webmaster + Ahrefs Free CSV import parsers, Keywords Everywhere
   volume hook, Common Crawl link-intersect logic + ETL plan constants.
9. **Index coverage** — sitemap/crawl/GSC diff, canonical/noindex
   conflict detection, IndexNow payload builder (upstream already ships
   the IndexNow service/UI). White-label report builder (markdown +
   HTML), alert rules with dedupe, SERP provider abstraction +
   per-client budget guardrails, technical checks (security headers,
   hreflang, sitemap, robots incl. AI crawlers, redirect chains/maps,
   image SEO), own JSON-LD schema builders, agency ops (content
   pipeline, SOP checklists, revenue attribution, brand monitoring).

10. **Free APIs (no paid credits)** — `freeApiProviders.ts`, own clients,
    zod-validated: PageSpeed Insights (keyless at shared low quota;
    free `GOOGLE_PSI_API_KEY` recommended — verified live 2026-12-14,
    keyless often 429), CrUX field data (same free Google key, enable
    both APIs on it; key required), Common Crawl index (no key;
    collinfo + NDJSON captures, 503/504 surfaced, no retry loop),
    Wayback CDX (no key; most-recent captures + snapshot URLs).
    Google autocomplete stays query-generation only in the Question
    Miner — the suggest endpoint is unofficial/unclear-terms, not wired.
11. **Processing lanes** — FreeLLM is the default free lane
    (`FREELLM_API_KEY`, base `https://freellm.allstarfeed.com/v1`,
    model `free`; Cliff's own free-token gateway, cloud key differs
    from desktop). It is also the fallback LLM for Sam/AI features when
    `OPENROUTER_API_KEY` is unset (`src/server/lib/openrouter.ts`);
    manual equivalent: `OPENROUTER_BASE_URL=https://freellm.allstarfeed.com/v1`
    - `OPENROUTER_MODEL=free` + FreeLLM key as `OPENROUTER_API_KEY`.
      Optional upgrades, all env-gated with hard caps: Jev/TypeSafe
      decisions (`JEV_API_KEY`, $0.042/1M input, output free), Groq fast
      inference (`GROQ_API_KEY`), Ergo big-context (Ergo-only
      `OPENROUTER_API_KEY`, model `amazon/ergo-1.0`, 100k-char prompt /
      4000-token caps), and the shared OpenRouter lane
      (`OPENROUTER_SHARED_API_KEY` — Muse plus every other/free
      OpenRouter model, NOT Claude-only; model per call, default
      `~anthropic/claude-sonnet-latest` alias verified on OpenRouter docs
      2026-11-20; 50k-char / 2000-token caps). Ergo and shared keys are
      separate so spend/limits never mix.
12. **MCP agency tools** (`src/server/mcp/tools/agency-tools.ts`,
    registered in `server.ts`, plugin bumped 1.0.37 → 1.0.38) so
    coding agents (Claude Code / n8n / Muse) pull agency info via the
    existing /mcp API-key/OAuth auth: `mine_questions` (≤5 seeds,
    depth ≤2), `estimate_traffic_potential`, `list_directory_checklist`,
    `list_pr_channels`, `firecrawl_scrape`, `firecrawl_map` (≤100),
    `pagespeed_insights`, `crux_field_data`, `common_crawl_captures`,
    `wayback_captures`, `freellm_text`, `jev_decide` (≤20 questions),
    `groq_text`, `ergo_text`, `openrouter_shared_text`,
    `serp_content_gap`, `agency_provider_status`. Costs stated in every
    tool description; paid inputs hard-capped in schemas.
13. **SERP Top-10 Content Gap Optimizer** — keyword + our URL → top 10
    (DataForSEO live $0.002 or 1 Serper credit), Firecrawl scrape
    capped at 10 competitors + our page (11 credits, estimate shown
    first), deterministic profile/gap analysis with zero LLM keys
    (outline, word count, topics, FAQ/schema, links, media; consensus
    ≥ half the top 10; missing topics/headings/questions; where we
    already win; target word-count range median→top-quartile, never a
    promise) + "above and beyond" brief. Synthesis lane selectable:
    freellm (default) / groq / ergo / shared. MCP tool done; Agency
    Tools UI section deferred (flagged, not built).

Optional sidecars live in `deploy/standalone/compose.sidecars.yaml`,
each behind a Compose profile (nothing runs by default): Uptime Kuma
(`uptime`), lychee (`links`), Unlighthouse (`lighthouse`).

### Env vars (all optional; features report not-configured without them)

- `DATAFORSEO_API_KEY` — existing; base64 of login:password. Powers
  OpenSEO data + Question Miner.
- `SERPER_API_KEY` — Serper.dev key, PAA/related-search fallback.
- `OPEN_PAGERANK_API_KEY`, `OPEN_PAGERANK_BASE_URL` — authority scoring.
- `BING_WMT_API_KEY` — Bing Webmaster Tools imports.
- `KEYWORDS_EVERYWHERE_API_KEY` — bulk volume second source.
- `FIRECRAWL_API_KEY`, `FIRECRAWL_BASE_URL` — Firecrawl scrape/map/crawl
  for prospect audits. External API service only (see license note).
  Wired through `deploy/standalone/compose.yaml` (init env),
  `scripts/celld/runtime/configure.mjs` (allowlist), `.env.example`,
  and `src/env.d.ts`. Keys are set in Coolify only; never commit values.

- `GOOGLE_PSI_API_KEY` — free Google Cloud key (enable PageSpeed
  Insights API + Chrome UX Report API on the same key; no billing).
- `FREELLM_API_KEY`, `FREELLM_BASE_URL`, `FREELLM_MODEL` — FreeLLMAPI
  free-token gateway; default free LLM lane.
- `JEV_API_KEY`, `JEV_MODEL` — TypeSafe Jev decisions.
- `GROQ_API_KEY`, `GROQ_MODEL`, `GROQ_BASE_URL` — Groq fast inference.
- `OPENROUTER_API_KEY` + `OPENROUTER_MODEL` — Ergo-only lane
  (default model `amazon/ergo-1.0`).
- `OPENROUTER_SHARED_API_KEY`, `OPENROUTER_SHARED_MODEL` — shared
  OpenRouter lane: Muse + every other/free model; model per call.

### License inventory (permissive only — Cliff's rule, 2026-12-14)

Rule: MIT / Apache-2.0 / BSD / ISC or similarly permissive ONLY, for
embedded code and sidecars. No GPL/AGPL/LGPL/MPL, no fair-code or
source-available (n8n, changedetection.io commercial licence), no
unclear/no-license code. If it isn't clearly permissive, we build our
own simple version or defer and flag it.

| Component                                                        | License                                  | How used                                                                                                                                                                                                                           |
| ---------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenSEO (every-app/open-seo)                                     | MIT                                      | The fork itself; attribution intact                                                                                                                                                                                                |
| Revenue Boomers agency toolkit                                   | (our code, in this MIT fork)             | Written from scratch; zero new dependencies                                                                                                                                                                                        |
| zod                                                              | MIT                                      | Already an upstream dependency; validation at provider boundaries                                                                                                                                                                  |
| Uptime Kuma (louislam/uptime-kuma)                               | MIT (verified 2026-12-14)                | Optional sidecar, profile `uptime`, off by default                                                                                                                                                                                 |
| Unlighthouse (harlan-zw/unlighthouse)                            | MIT (verified 2026-12-14)                | Optional sidecar, profile `lighthouse`, off by default                                                                                                                                                                             |
| lychee (lycheeverse/lychee)                                      | Apache-2.0 OR MIT (verified 2026-12-14)  | Optional sidecar, profile `links`, off by default                                                                                                                                                                                  |
| DataForSEO / Serper / Open PageRank / Bing / Keywords Everywhere | Commercial APIs (no code embedded)       | Env-gated HTTP clients written by us                                                                                                                                                                                               |
| Firecrawl                                                        | AGPL upstream — **no code in this repo** | External API service only; our own client (`firecrawlProvider.ts`) calls api.firecrawl.dev (or a self-hosted internal instance via `FIRECRAWL_BASE_URL`). Internal tool for prospect audits, not sold/packaged (Cliff, 2026-12-14) |

| Google PSI / CrUX APIs | Free tier, commercial: yes | Own HTTP clients; optional free key, no code embedded |
| Common Crawl index / Wayback CDX | Public data, commercial: yes | Own HTTP clients, no key; be considerate with rate (shared non-profit services) |
| FreeLLMAPI (Cliff's instance) | Own instance, commercial: yes | External OpenAI-compatible service; own client (`freellmProvider.ts`) |
| Jev (TypeSafe) / Groq / OpenRouter (Ergo + shared) | Commercial APIs, commercial: yes | Env-gated HTTP clients written by us; separate Ergo/shared OpenRouter keys |

Firecrawl note: including it does not put AGPL code in this fork — we
never copy, embed, or vendor Firecrawl code or its SDK. We call it over
HTTP as a service, the same as DataForSEO/Serper. If a self-hosted
Firecrawl instance is ever run, it stays a separate internal service;
this tool is internal and not distributed to clients.

Explicitly NOT used for licensing reasons: axe-core (MPL-2.0),
Twenty/EspoCRM (AGPL), Metabase/Grafana (AGPL),
n8n (fair-code), changedetection.io (commercial licence restrictions),
schema-dts (Apache-2.0 but unnecessary — own JSON-LD builders instead),
sentence-transformers/spaCy sidecars (deferred; token similarity covers
clustering without a Python service).

### Deferred / next

- Persistence: pipeline/directory-claim/competitor snapshots are typed
  models + pure logic today; DB tables (SQLite+Postgres dual schema +
  migrations) are the next build step. UI checklist state is page-local.
- Scheduled jobs (placement monitor, competitor diff, GSC snapshots,
  backlink diff) need the persistence layer + scheduler wiring.
- Common Crawl DuckDB ETL job (plan constants exist; no bulk download
  code yet — watch disk).
- GSC-vs-live mismatch view, seed-list import presets, branding,
  client portal. (MCP agency tools shipped 2026-12-14; Agency Tools
  UI section for the SERP gap optimizer still deferred.)
- Verify Open PageRank's current endpoint and Keywords Everywhere API
  shape with real keys before relying on them.

### Deploy

Coolify accepts only ONE compose file, so the upstream
`compose.build.yaml` override is merged into
`deploy/standalone/compose.yaml`: the `x-app` anchor builds from this
checkout (`build: context: ../.., dockerfile:
deploy/standalone/Dockerfile`) with local image tag
`openseo-revenue-boomers:latest` instead of pulling the ghcr upstream
image. Point the Coolify resource at this repo/branch, compose file
`/deploy/standalone/compose.yaml`, add env vars in Coolify (keys are
pasted by Cliff only), redeploy, then verify Agency Tools loads,
provider chips are on, and a Question Miner seed returns clusters.
Watch Hetzner RAM/disk during the build; sidecar profiles stay off
unless explicitly enabled.
