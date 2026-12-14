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

## Agency toolkit (built 2026-12-14, local only — not yet deployed)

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
  MCP tools for the new modules, client portal.
- Verify Open PageRank's current endpoint and Keywords Everywhere API
  shape with real keys before relying on them.

### Deploy next steps (once Cliff adds the DataForSEO key)

Live seo.allstarfeed.com still runs the prebuilt upstream image.
To ship this fork: switch the Coolify resource from the prebuilt image
to building from this repo/branch (add `deploy/standalone/compose.build.yaml`
per docs/SELF_HOSTING_DOCKER.md), add the optional env vars above in
Coolify, redeploy, then verify Agency Tools loads and Question Miner
returns clusters for a test seed. Watch Hetzner RAM/disk during the
build; sidecar profiles stay off unless explicitly enabled.
