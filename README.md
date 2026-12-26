# Tanuki — Smart Wardrobe & AI Outfit Stylist

**Live site:** `https://tanuki-style.pages.dev` · **Repository:** `https://github.com/kelvinwong623/tanuki.git`

Tanuki is a privacy-first, responsive (Desktop + 5-slot Mobile) web application for cataloging your wardrobe with AI photo scanning, generating outfits using color theory, live weather, style trends, and optional personal styling context, and logging what you wear over time. It uses a flat, hairline-bordered Uniqlo Option A storefront design (`box-shadow: none`) with **4 color palettes × Light / Dark / Auto** plus **Soft Neutral Wells**.

---

## Zero-Server-Storage Privacy Architecture

**No user data, uploaded photos, accounts, saved outfits, or personal API keys are ever stored on the website server or in a server database.**

Users choose where their closet lives:

1. **Local Browser Storage (`IndexedDB` via `LocalBrowserStore`)**: Private to the user's browser/device (including Guest mode).
2. **Personal Google Drive (`drive.file` scope via `GoogleDriveStore`)**: Synced directly from the browser to the user's own Google Drive so the same closet works across phones and computers worldwide.
   - **New users:** stored at **`Tanuki/tanuki-wardrobe.json`** in `My Drive`.
   - **Existing legacy users:** if an older **`Atelier Wardrobe/atelier-wardrobe.json`** folder/file is found, Tanuki **never silently renames it**. Instead, it preserves existing filenames during saves and shows an in-app approval modal (`#drive-rename-modal`, also accessible anytime in **Settings → Rename Drive Folder to Tanuki…**) to rename in place with zero data loss or re-upload.

### Schema & Metadata Versioning
- **`CURRENT_SCHEMA_VERSION = 4`** (`static/storage.js`): tracks storage payload format.
- **`CURRENT_METADATA_VERSION = 2`** (`static/wardrobe_utils.js`): tracks scan metadata richness separately from images. Existing studio photos **never become obsolete** when new metadata fields roll out—legacy items stay valid and are flagged cleanly for optional targeted rescanning.

---

## Complete Feature Guide

### 1. Wardrobe
- **Clean Navigation & Action Bar:** Top navigation contains tabs only; Search and the prominent **Add** button live directly inside the Wardrobe view above the category chip rail (`All`, `Tops`, `Bottoms`, `Outerwear`, `Dresses`, `Shoes`, `Accessories`).
- **Sorting, Filtering & Views:** Sort by Date Added, Name, Category, Color, or Wear Count (toggle ascending/descending); filter drawer for Subcategory, Brand, Season, and Weather; **Grid / List** toggle; inline **`F/B`** photo toggle on pieces with Front + Back views.
- **Multi-Select & Batch Delete Safety:** **`Select`** rail button opens bulk actions with a live **saved-outfit impact badge**. Clicking **`Delete Selected`** opens an in-app **`Confirm Batch Delete`** modal (`#bulk-delete-modal`) showing exact pieces to delete, affected saved outfits, and a choice to either delete affected outfits or keep/update them (automatically dropping any outfit left with 0 pieces while keeping calendar history intact).
- **Stale Metadata Detection & Targeted Rescan:** When items were scanned with an older metadata version or are missing core fields (`colors`, `fabric`, apparel `fit`, `formality`, `temp_min_f`/`temp_max_f`, `weather_tags`, `style_tags`), a top banner surfaces the exact count with **`Rescan Stale Pieces`**, **`Select Stale`**, and **`Fill Defaults (No Scan)`**, alongside flat **`OLDER METADATA`** badges on affected cards.
- **Starter Pack:** **`Load 13 Starter Pieces`** loads a 13-item test closet (7 items include Front + Back views).

### 2. Item Detail Modal (Read-First 60/40 PDP)
- Front/Back thumbnail rail, multi-color chip editor, automatic wear counter (`− / +`), **`Style With This`**, **`Log to Calendar`**, and collapsible **`Studio Photo & Rebuild`** and **`Edit Details & Re-scan`** accordions.
- **Photo Quality Clarity Box (`0–100%`):** Displays the piece's combined local + optional AI clarity score. Scores under `70%` show an inline alert with one-tap **`↻ Replace Front Photo`** and **`+ Add Back Photo`** actions.
- **Older Scan Metadata Notice (`#pdp-stale-meta-box`):** Displays the item's metadata version gap (`v<old> → v2`), missing fields, and one-tap **`↻ Re-scan This Piece`** without replacing the photo.
- **Cutout & Studio Rebuild:** Run **`$0` Free Cutout Front** on-device, or optionally regenerate a Paid AI Studio Photo (with custom context) while keeping the original photo so you can revert anytime.

### 3. Add & AI Scan Pieces
- **30-Photo Per-Batch Cap & Folder Guard:** Enforced via `MAX_UPLOAD_BATCH_SIZE = 30` and `enforceUploadBatchCap()` in `static/wardrobe_utils.js`. Displays visible cap copy (`Max 30 photos per batch`), a live `0 / 30` staged counter, a **`Batch Full (30 / 30)`** state with inline notice banner, skipped-file toast counts, and **whole-folder drop rejection** (prompting users to batch-select photos for smooth mobile/desktop memory).
- **3-State Photo Processing Mode:**
  1. **Original Photo (`$0 · Instant`)** — keeps uploaded photo as-is (recommended when uploading pre-made studio JPEGs).
  2. **`$0` Browser Cutout (`Default · Private`)** — removes backgrounds on-device via `static/bg_removal.js`.
  3. **Clean Studio Photo (`Paid / Included`)** — AI flat-lay studio rendering for Front & Back.
- **Instant Local Photo Quality Score (`< 15 ms`, `$0`):** Evaluates sharpness, lighting, background contrast, and framing strictly on-device. Only objective physical quality signals are relayed during AI scans (no heuristic category/color guesses, preventing anchoring bias).
- **Front + Back Pairing, Duplicate Detection & Compression:** Client-side compression keeps Google Drive lean (`<= 720px` wardrobe copies, smaller scan payloads), supports pairing two apparel photos as Front + Back, detects duplicates, and scans at **`concurrency = 3`**.
- **Collapsed Reference Drawers:**
  - **Photo Guidelines & Setup Tips** (3×3 data-backed guide covering daylight/white balance, steaming wrinkles, symmetry, fastening buttons/zips, hat crown shaping, Front + Back, poles/clutter, cropped/dark frames, single item per frame, iPhone JPEG tip, and 30-photo batching).
  - **Local Smart Scan vs. AI Photo Scan** comparison table.
  - **Scanner Status, Quota & API Info**.

### 4. Outfit Stylist
- Live city autocomplete & weather via Open-Meteo, occasion pills, Daytime/Nighttime/All Day filter, style & advanced filters, piece swapping, Save Look, and Log to Calendar.
- **Optional About Me AI Styling Profile** (stored client-side in Settings): skin depth, undertone, face shape, build, height/weight, silhouette goal, style notes, and an optional **`$0` Free Vision profile photo** for personalized AI outfit context (rule-based local stylist ignores it).
- **Paid Virtual Try-On (`POST /api/outfit-tryon`):** Renders a generated outfit directly onto the user's optional profile photo using the paid image key only.

### 5. Outfit Calendar
- Monthly calendar view with wear logging, date tracking, and outfit wear insights (`static/calendar_utils.js`).
- **Photo-to-Closet Matching (`POST /api/match-outfit-photo`):** Upload an outfit photo to match pieces already in your wardrobe.

### 6. Explore, Shop Fit Check & Piece Suggester
- **Explore:** Weekly curated style trends (`static/weekly-trends.json` + `/api/explore-weekly`), AI Lookbook generation (`/api/explore-generate`), and model try-on (`/api/explore-tryon`).
- **Shop Fit Check (`POST /api/shop-fit-check`):** Upload a store photo or paste a product URL to check how a potential purchase pairs with your existing closet.
- **Piece Suggester (`POST /api/suggest-pieces`):** Recommends high-impact wardrobe gaps to buy next.

### 7. Trip Planner
- Destination weather lookup + day-by-day capsule outfits and packing list generation (`POST /api/trip-plan`; Tier 2+ or BYOK).

### 8. Saved Outfits & Wardrobe Stats
- Favorite looks, wear counts, top color palettes, fabric/brand breakdowns, most-worn vs. unworn pieces, average formality, and calendar coverage metrics.

### 9. Settings (`BASIC` / `ADVANCED` / Admin `SYSTEM & ERRORS`)
- **BASIC:** Profile & Google Drive sync (plus **`Rename Drive Folder to Tanuki…`** when legacy names exist), optional **About Me** profile + photo, Weather & default city, Appearance (4 palettes × Light/Dark/Auto + Soft Neutral Wells + font size / compact grid), AI provider & API key inputs (`Gemini`, `OpenAI`, `Claude`) with zero-cost `/api/ai/verify-key` ping and `/api/ai/check-features` diagnostics.
- **ADVANCED:** Account tier badge & Dev Tier Preview (Admin only), Admin Usage Dashboard & quota reset, Export / Import JSON Backup (with keys stripped on export), Load/Remove 13 Starter Pieces, and Wipe Local Browser Data.
- **SYSTEM & ERRORS (Admin & Test Accounts Only):** Live `/api/health` ping & latency, storage path/mode, Schema/Metadata versions, closet & stale counts, server key readiness flags (no keys exposed), plus a **client-only 50-entry error log** capturing uncaught runtime errors, unhandled promise rejections, and failed API calls (with filter, stack traces, `Copy Report`, `Test Error`, and `Clear Log`). Global error toast popups surface unexpected errors immediately to users.

---

## 4-Tier Access, Dual-Key AI Split & Quotas

| Tier | Role | Wardrobe Limit | Owner AI Key Access | Cloud Drive Sync | Extra Features |
| :--- | :--- | :---: | :--- | :---: | :--- |
| **Tier 0** | Guest (`guest@local.browser`) | `200` items | None (Local Scan / BYOK) | Local only | Core Wardrobe, Stylist, Calendar, Stats |
| **Tier 1** | Free Allowlisted | `400` items | None (Local Scan / BYOK) | Yes | Adds Explore Trends & Cloud Sync |
| **Tier 2** | Paid Allowlisted | `400` items | Weekly quota (`100/wk` default) + `$10` spend cap | Yes | Adds Trip Planner, Piece Suggester, Owner AI |
| **Tier 3** | Admin / Developer | **Unlimited** | Unthrottled owner keys | Yes | All features, Dev Tier Preview, Usage Dashboard |

**Strict Dual-Key Isolation:**
- **`GEMINI_FREE_API_KEY`**: used strictly for text & vision routes (`/api/analyze`, `/api/recommend`, `/api/match-outfit-photo`, `/api/shop-fit-check`, `/api/suggest-pieces`, `/api/trip-plan`, `/api/trends`).
- **`GEMINI_PAID_API_KEY`**: used strictly for paid image generation / virtual try-on (`/api/studio-photo`, `/api/explore-generate`, `/api/explore-tryon`, `/api/outfit-tryon`, `/api/validate-person-photo`). Never cross-routed.

---

## Project Structure & Dual-Backend Parity

```text
tanuki/
├── static/                        # Cloudflare Pages build output (zero build step)
│   ├── index.html                 # Single-page app shell & modals (parallel CSS module links)
│   ├── styles.css                 # Compatibility @import manifest for static/css/01..10
│   ├── css/                       # 10 cascade-ordered Uniqlo Option A flat stylesheets (01..10)
│   ├── app.js                     # Thin SPA entry point bootstrapping modular static/js/*
│   ├── js/                        # 13 focused feature ES modules (state, api_and_quota, color_and_items,
│   │                              # storage_sync, image_processing, wardrobe_view, item_modal, upload_scan,
│   │                              # stylist_and_explore, stats_view, calendar_and_shopcheck, events_*)
│   ├── storage.js                 # IndexedDB + GoogleDriveStore (Tanuki rename approval & XHR progress)
│   ├── wardrobe_utils.js          # Pure helpers: batch cap, batch delete, stale metadata, fingerprint matching
│   ├── calendar_utils.js          # Pure calendar grid & wear insight helpers
│   ├── bg_removal.js              # On-device $0 cutout engine
│   ├── theme_system.js            # 4 palettes x Light/Dark/Auto manager
│   ├── weekly-trends.json         # Curated Explore fallback trends
│   └── explore/                   # Bundled male/female Explore archetype assets
├── app/                           # Python local server modules (Google-style docstrings)
│   ├── ai_stylist.py              # Compatibility facade re-exporting app/stylist/*
│   ├── stylist/                   # Modular AI stylist (constants, _dispatch, providers, garment, outfits, planning, shop_fit)
│   ├── server_helpers.py          # .env loader, OAuth bearer check, key/quota helpers & secret redaction
│   ├── server_routes_get.py       # GET /api/* & static asset route handler
│   ├── server_routes_post.py      # POST /api/* route handler
│   ├── access.py / quota.py / color_utils.py / starter_wardrobe.py / weather.py
├── functions/                     # Cloudflare Pages Functions (Web Standard ES modules, zero Node builtins)
│   ├── api/[[path]].js            # Thin catch-all /api/* entry router
│   └── _lib/
│       ├── ai_stylist.js          # ES barrel re-exporting functions/_lib/stylist/*
│       ├── stylist/               # 1-to-1 JS parity mirrors of app/stylist/*
│       ├── api_helpers.js         # Shared CF response, OAuth, key/quota & redaction helpers
│       ├── api_get_routes.js      # GET /api/* routes
│       ├── api_post_routes.js     # POST /api/* routes
│       └── access.js / quota.js / color_utils.js / starter_wardrobe.js / weather.js
├── tests/
│   ├── helpers.py                  # Ephemeral server fixture & modular source readers
│   ├── test_access_and_quotas.py   # Tiers, allowlists, dual-key quotas & spend caps
│   ├── test_ai_providers_and_keys.py # Provider routing, discovery fallback & key ping
│   ├── test_wardrobe_and_upload.py # Multi-color, quality score, batch cap/delete & stale metadata
│   ├── test_stylist_and_tryon.py   # About Me profile, prompt injection & virtual try-on
│   ├── test_calendar_and_shopping.py # Calendar utils, outfit photo match & Shop Fit Check
│   ├── test_storage_and_drive.py   # Drive sync, modal integrity, mobile/Stats guards & modularization checks
│   └── test_cloudflare_parity.py   # Cloudflare Pages Functions parity checks
├── .githooks/
│   ├── pre-commit                 # Runs node --check on all JS modules + full unittest suite
│   └── pre-push                   # Blocks accidental direct pushes to production main
├── server.py                      # Thin local stateless HTTP server entry point (`TanukiStatelessHandler`)
├── wrangler.toml                  # Cloudflare Pages & USAGE_QUOTA_KV config
├── README.md                      # This file
└── AGENTS.md                      # Engineering & AI-agent continuity handbook
```

**Parity rule:** Any API, quota, prompt, or access change must stay in lockstep between `server.py` + `app/*.py` and `functions/api/[[path]].js` + `functions/_lib/*.js` (with **zero Node.js built-in imports** inside `functions/`).

---

## API Endpoints Overview

| Group | Endpoints |
| :--- | :--- |
| **Access & Config** | `/api/health`, `/api/config`, `/api/access/unlock`, `/api/access/verify`, `/api/quota`, `/api/admin/usage`, `/api/admin/usage/reset` |
| **AI Verification** | `/api/ai/verify-key` *(zero-cost `/v1beta/models` ping)*, `/api/ai/check-features` |
| **Scanning & Photos** | `/api/analyze`, `/api/studio-photo`, `/api/validate-person-photo`, `/api/starter-wardrobe` |
| **Styling & Planning** | `/api/recommend`, `/api/outfit-tryon`, `/api/match-outfit-photo`, `/api/shop-fit-check`, `/api/suggest-pieces`, `/api/trip-plan` |
| **Explore & Weather** | `/api/trends`, `/api/weekly-trends`, `/api/explore-weekly`, `/api/explore-generate`, `/api/explore-tryon`, `/api/cities`, `/api/weather` |

---

## Working From Another Computer & Fresh AI Sessions

1. **Clone or pull the repository:**
   ```bash
   git clone https://github.com/kelvinwong623/tanuki.git
   cd tanuki
   git pull origin main
   ```
   *(Branches `main` and `redesign/uniqlo-store` are kept in sync.)*
2. **Run locally (Python 3.10+, Node.js optional for JS parity/util tests):**
   ```bash
   python server.py
   ```
   Defaults to `http://0.0.0.0:8080` (override with `HOST=127.0.0.1` and `PORT=8765`).
3. **Enable the pre-commit test hook and run the full test suite (`35` tests across `7` modules):**
   ```bash
   git config core.hooksPath .githooks
   python -m unittest discover -s tests -v
   ```
   *(Every `git commit` then automatically runs `node --check` on frontend JS modules plus the full Python/Node test suite before allowing the commit.)*
4. **Access your wardrobe data:** Sign in to the live site (or your local instance with Google OAuth configured) using your Google account—your closet, outfits, calendar logs, and settings sync automatically from Google Drive (`Tanuki/tanuki-wardrobe.json` or legacy `Atelier Wardrobe/atelier-wardrobe.json`).
5. **Starting a fresh AI / Antigravity conversation on another machine:** Open the cloned repo as your workspace and ask the agent to read `README.md`, `AGENTS.md`, and run `git log -n 15 --oneline`. That restores full architecture context, design invariants, and recent milestone history immediately without needing the old chat transcript.

---

## Deploy on Cloudflare Pages

Cloudflare Pages serves `static/` with unlimited bandwidth and routes `/api/*` through `functions/api/[[path]].js`.

1. [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages** → **Create** → **Pages** → **Connect to Git** → select **`kelvinwong623/tanuki`**.
2. Build configuration:
   - **Framework preset:** `None`
   - **Build command:** *(leave blank)*
   - **Build output directory:** `static`
3. KV binding: `USAGE_QUOTA_KV` is bound in [`wrangler.toml`](wrangler.toml) so quota & spend tracking survive redeploys. Optional `WEEKLY_TRENDS_KV` caches Explore weekly trends.
4. Push to **`dev`** to deploy the live preview (`https://dev.tanuki-style.pages.dev`). Direct pushes to `main` (production: `https://tanuki-style.pages.dev`) are blocked by `.githooks/pre-push` until explicitly approved (`ALLOW_PROD_PUSH=1 git push origin main`).

### Environment Variables (Cloudflare Pages → Settings → Environment variables)

> **Never commit real emails, passwords, or API keys to Git.** Configure all values in Cloudflare Pages (or a local `.env` that stays gitignored). Check carefully for accidental trailing spaces in variable names (e.g. `GEMINI_PAID_API_KEY`).

| Variable | Purpose |
| :--- | :--- |
| `GOOGLE_CLIENT_ID` | Google OAuth 2.0 Web Client ID for Drive sync (add `https://tanuki-style.pages.dev` and `http://localhost:8080` to Authorized JavaScript origins). |
| `SITE_PASSWORD` *(alias `ATELIER_SITE_PASSWORD`)* | Site unlock password gate. |
| `ADMIN_EMAILS` *(aliases `ATELIER_ADMIN_EMAILS`, `DEVELOPER_EMAILS`)* | Comma-separated Tier 3 Admin emails (e.g. `admin@example.com`). |
| `PAID_TIER_EMAILS` *(aliases `ATELIER_PAID_TIER_EMAILS`, `TIER2_EMAILS`)* | Comma-separated Tier 2 Paid emails (e.g. `paid@example.com`). |
| `FREE_TIER_EMAILS` *(aliases `ATELIER_FREE_TIER_EMAILS`, `WHITELIST_EMAILS`)* | Comma-separated Tier 1 Free emails (e.g. `member@example.com`). |
| `GEMINI_FREE_API_KEY` | Owner Gemini key strictly for free text/vision scanning & outfit styling. |
| `GEMINI_PAID_API_KEY` | Owner Gemini key strictly for paid Studio Photos & Virtual Try-On. |
| `GEMINI_API_KEY` | Legacy single-key fallback (optional). |
| `OPENAI_API_KEY` / `CLAUDE_API_KEY` | Optional owner keys for OpenAI / Claude fallback. |
| `OWNER_WEEKLY_SCAN_LIMIT` | Tier 2 weekly scan quota (default `100`). |
| `OWNER_WEEKLY_IMAGE_LIMIT` | Tier 2 weekly image quota (default `100`). |
| `OWNER_PAID_SPEND_LIMIT_CENTS` | Hard spend cap in cents for owner paid-image key (default `1000` = `$10.00`). |
| `REQUIRE_OAUTH_FOR_OWNER_KEY` | Optional flag requiring OAuth token verification before using owner keys. |
| `HOST` / `PORT` / `ATELIER_QUIET` | Local Python `server.py` runtime options. |
