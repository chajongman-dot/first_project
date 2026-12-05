# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Web app that recognizes ingredients from a fridge photo and recommends recipes, using the OpenRouter model `nvidia/nemotron-3.5-super-vl:free` for both vision and text. It is specified in three stages in `PRD_step1.md`, `PRD_step2.md`, `PRD_step3.md` (written in Korean). All three steps are implemented: 1 (ingredient recognition), 2 (recipe generation), 3 (accounts, profiles, saved recipes).

## Commands

- Run: `npm start` (runs `node --env-file=.env server.js`, port 3000, override with `PORT`). Needs Node 20+ (`--env-file`); there are no dependencies to install.
- Syntax check: `node --check server.js && node --check store.js`. There are no tests or linter; API/UI checks were done with throwaway scripts (Node `fetch` against a server started with `DB_PATH=<scratch>/x.db PORT=<other>`), never against the real `data/app.db`.
- Stop a background server: `pkill -f "node --env-file=.env server.js"`.
- To test the UI headlessly, drive Chrome (`--headless=new --screenshot` or `--dump-dom`) against a temporary page that copies `public/index.html` and injects a script calling `pick(file)`. Delete such temp pages afterwards.

## Architecture

- `server.js` is a single zero-dependency Node HTTP server that also serves `public/`.
  - `POST /api/recognize` takes `{image: dataURL}` and returns `{ingredients: [{name, quantity, confidence}]}`.
  - `POST /api/recipes` takes `{ingredients, options}` and returns `{recipes, assumed}`. Options: servings, maxMinutes, diet, cuisine (any/korean/western/chinese/japanese), level (any/easy/medium/hard), exclude, avoid, note. Exclusions, avoided titles, and the chosen level are all re-checked in `filterRecipes`.
  - Both go through `callChat()`, which retries 429/5xx with backoff and times out at 60s. Model output is parsed leniently (code fences stripped) and validated; invalid output triggers one re-request, then 422.
  - Exclude-ingredient filtering and "avoid already-shown titles" are enforced server-side in `filterRecipes`, not only in the prompt.
  - Each recipe gets a `photo` looked up from Wikipedia page images (`findPhoto`: English `image_query` first, then Korean title). Lookup failure never fails the request. Results are approximate stock photos, not the actual dish.
  - Rate limits are in-memory per IP and separate for each endpoint.
- `store.js` is the persistence layer (built-in `node:sqlite`, `data/app.db`, override with `DB_PATH`): users, sessions, profiles, saved_recipes. Passwords use scrypt; only a SHA-256 of the session token is stored. Every saved-recipe query filters by `user_id`, so another user's id returns 404. Deleting a user cascades to everything.
- Account routes live in `handleAccount()` in `server.js`: `/api/me`, `/api/auth/{signup,login,logout}`, `/api/profile`, `/api/account` (DELETE, needs password), and `/api/saved[/:id[/favorite]]` for saved recipes (not `/api/recipes`, which is generation). Mutating `/api` requests must be `application/json` and, if `Origin` is present, same-origin (CSRF guard, with a `SameSite=Lax` HttpOnly cookie). Set `COOKIE_SECURE=1` behind HTTPS. Login/signup are rate limited (10/min/IP).
- When logged in, `/api/recipes` always merges the profile's allergies and excluded ingredients into `exclude` server-side. Saved recipes are re-validated with `parseRecipes`, and only `upload.wikimedia.org` photo URLs are kept.
- `public/index.html` is a single-page frontend that holds all UI logic.
  - `pick(file)` validates and resizes to 1280px, then calls `recognize()` automatically. Drop, file selection, and paste all feed `pick`.
  - The confirmed ingredient list is held in the `confirmed` variable and `sessionStorage['ingredients']`. It opens the step 2 panel.
  - All model-generated text is inserted with `textContent` (via the `el()` helper), never `innerHTML`.

## Secrets

User data lives in `data/` (git-ignored). `OPENROUTER_API_KEY` lives in `.env` (git-ignored, mode 600) and is used only on the server. `.env.rtf` is the original unconverted copy of the key; do not read or print it. `.env.example` is the template.

## Model and API gotchas

- Nemotron spends reasoning tokens that count against `max_tokens`. For recipes this caused empty or truncated JSON, so `/api/recipes` sends `reasoning: {enabled: false}`. Recognition uses `max_tokens` 2000 with reasoning on.
- OpenRouter free models are limited to 50 requests per day on the account (error `free-models-per-day`, HTTP 429 with `limit_source: openrouter_free_tier_daily`). Heavy testing exhausts it; it resets at 00:00 UTC. Check with a one-token request before assuming a code bug.
- `google/gemma-*:free` models share a Google upstream pool and often return 429, so Nemotron is used instead.
- `node:sqlite` prints an ExperimentalWarning on startup in Node 24; it works and is expected.
- The same photo yields slightly different ingredient names and counts per call (e.g. 양배추 vs 배추); users can edit the list.
- A pasted or attached file icon (generic JPG icon) is not a photo; Finder's Cmd+C then paste can produce it. Ask for the file path instead.

## Run-time health check (project requirement)

The app must use the real OpenRouter model for recognition and recipes, and on every run verify that the API key and model work, reporting any problem and its cause.

- `server.js` runs `healthCheck()` once at startup (a 5-token real request) and prints `✅`/`❌` with the classified cause to the terminal.
- `classifyUpstream()` maps failures to kinds: `daily_limit` (with reset time in KST), `key_invalid`, `no_credit`, `busy`, `timeout`, `network`, `upstream_error`. `daily_limit`/`key_invalid`/`no_credit` are never retried, to avoid wasting quota.
- Every real model call updates the cached `health`; `GET /api/health` returns it without calling the model. `POST /api/health/check` re-checks (throttled to once per 30s) and uses one request of quota.
- The UI banner at the top of `public/index.html` shows the state (green ok / red problem with a "다시 점검" button) and is refreshed after each recognize/recipes call.
- Local per-IP rate limiting (HTTP 429, "요청이 너무 잦습니다") is distinct from upstream limits; keep the two messages different.
