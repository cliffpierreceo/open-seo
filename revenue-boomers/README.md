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
- GitHub fork under cliffpierreceo was attempted 2026-12-12 and blocked:
  GitHub App integration returned 403 "Resource not accessible by
  integration" on POST /repos/every-app/open-seo/forks. The local fork is
  the working copy until Cliff forks in the GitHub UI or the app permission
  is fixed; then add that repo as `origin` and push this branch.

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
