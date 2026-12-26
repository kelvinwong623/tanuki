# Project Guidelines — Tanuki

**Repository:** `https://github.com/kelvinwong623/tanuki.git` · **Production:** `https://tanuki-style.pages.dev`

## New-Machine / Fresh-Session Onboarding
When starting work on a new computer or in a fresh AI conversation:
1. Read `README.md` for the full feature map, API routes, access tiers, and env vars.
2. Read this file (`AGENTS.md`) for architectural and verification invariants.
3. Run `git log -n 15 --oneline` to catch up on recent milestones, fixes, and design decisions.

## Git & Multi-Machine Continuity Rules
- Write clear, descriptive Git commit messages stating **what changed and why** so another machine or session immediately understands history from `git log`.
- Keep `README.md` updated whenever user-facing features, env vars, storage paths, or test counts change.
- Enable the pre-commit hook on every machine: `git config core.hooksPath .githooks` (automatically runs `node --check` + `python -m unittest discover -s tests -v` before every commit).
- Run `python -m unittest discover -s tests -v` (plus `node --check` on modified JS files) before committing.
- Add new tests into the matching feature module under `tests/` (`test_access_and_quotas.py`, `test_ai_providers_and_keys.py`, `test_wardrobe_and_upload.py`, `test_stylist_and_tryon.py`, `test_calendar_and_shopping.py`, `test_storage_and_drive.py`, `test_cloudflare_parity.py`) instead of recreating a monolithic test file.
- **Production Release Gate (`dev` → `main`):** Do all normal work, commits, and preview pushes on **`dev`** (auto-deploys to `https://dev.tanuki-style.pages.dev`). `.githooks/pre-push` blocks direct pushes to `main` (production). Only merge/push to `main` after explicit user approval using `ALLOW_PROD_PUSH=1 git push origin main`.
- Keep `main` and `dev` history clean and descriptive so another machine or session immediately understands what is unpublished vs. live.
- **Never commit** `.env`, secrets, API keys, passwords, user wardrobe data, or personal email addresses.

## Privacy & Storage Invariants
- **Zero Server Storage:** Never store user accounts, wardrobe items, uploaded photos, saved outfits, or user API keys on the server disk or in a server database.
- **Naming Continuity:** Use **`Tanuki`** (`tanuki_*`, `X-Tanuki-*`, `TANUKI_*`) for all new code, headers, docs, and storage keys. Legacy `atelier_*` / `X-Atelier-*` / `ATELIER_*` fallbacks and IndexedDB `DB_NAME = "atelier_wardrobe_v2"` are kept strictly for non-destructive backward compatibility so existing user closets, preferences, and Cloudflare env vars never break.
- All user data stays client-owned in Browser `IndexedDB` (`LocalBrowserStore`) or the user's personal Google Drive (`GoogleDriveStore`, `drive.file` scope).
- **Drive Naming & Approval:** New users store data at `Tanuki/tanuki-wardrobe.json`. Legacy `Atelier Wardrobe/atelier-wardrobe.json` folders/files must **never** be renamed silently—detect them and require explicit user approval via `#drive-rename-modal` (`renameLegacyToTanuki()`).
- **Schema vs. Metadata Versioning:** Keep `CURRENT_SCHEMA_VERSION` (`static/storage.js`) and `CURRENT_METADATA_VERSION` (`static/wardrobe_utils.js`) distinct. Bump `CURRENT_METADATA_VERSION` when adding new scan metadata fields so older items are surfaced as `OLDER METADATA` for optional targeted rescanning without invalidating existing photos.

## Dual-Backend Parity, Modularity & Key Isolation
- Keep Python (`server.py`, `app/server_*.py`, `app/stylist/*.py`) and Cloudflare Pages Functions (`functions/api/[[path]].js`, `functions/_lib/api_*.js`, `functions/_lib/stylist/*.js`) in strict parity, preserving the thin compatibility facades (`app/ai_stylist.py`, `functions/_lib/ai_stylist.js`).
- Keep frontend code modular under `static/js/*.js` (bootstrapped by `static/app.js`) and `static/css/01..10.css` (linked in exact cascade order in `static/index.html`) so parallel subagents can edit separate feature modules cleanly without file collisions.
- Document every new or modified function with clear JSDoc (`@param`, `@returns`) in JS or Google-style docstrings (`Args:`, `Returns:`) in Python.
- **Zero Node.js built-ins** inside `functions/` (Web APIs only for Cloudflare Workers runtime).
- Preserve strict dual-key separation: `GEMINI_FREE_API_KEY` is for text/vision only; `GEMINI_PAID_API_KEY` is for paid image generation / virtual try-on only.

## UI, Design & Test Invariants
- **Uniqlo Option A flat storefront:** keep `box-shadow: none` everywhere, crisp `1px` hairline borders, minimal/sharp radii, and support Light, `[data-theme="dark"]`, and `[data-theme="dark"][data-light-wells="true"]`.
- Maintain **zero duplicate HTML `id="..."` attributes** in `static/index.html`.
- Keep **`MAX_UPLOAD_BATCH_SIZE = 30`** (`static/wardrobe_utils.js`) and whole-folder drop guarding active on `#drop-zone`.
- Keep **`Load 13 Starter Pieces`** at exactly `13` items (asserted by existing Python and Cloudflare parity tests).
- Never pass heuristic guesses (estimated category, fabric, color) into AI scan prompts—only objective physical photo-quality signals.
