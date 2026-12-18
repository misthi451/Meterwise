# Meterwise: LLM cost optimizer

Estimate LLM API spend, see which savings levers hold up, and share a public report. All cost math is deterministic code (`engine.js`). AI is used only to turn plain English into workload rows.

## Status (read this first)
| Area | Status |
|---|---|
| Cost engine, validation, stale-data handling | Unit tested (20 tests) |
| Server routes (intake, report, email, share page, Open Graph), share-link HTTPS, rate limiting, error handling, `.env` parsing | Tested against **local mock** OpenAI, Supabase and Resend servers (21 tests). **Not yet tested against the real services.** |
| OpenAI pricing | **Verified** against https://developers.openai.com/api/docs/pricing (re-checked 2026-12-18): gpt-6.3-astra $8/$40, gpt-6.2-sol $2/$10, gpt-6-luna $0.10/$0.50 per 1M tokens, cached input (5%, 5%, 10% of input) and 50% Batch rates. Requests over 272K input tokens use a higher rate that is **not modelled**, so they get no savings claim |
| Anthropic, Google, Mistral, DeepSeek, open-weight host | **Unverified sample prices.** They can be your *current* model, but their spend is illustrative and **no savings are claimed for them**. Replace them (below) to enable full analysis |
| Browser/mobile testing | Not done. Check the UI manually before submitting |

## Setup
Node 18+, no npm dependencies.
```
cp .env.example .env     # fill in values; the server reads .env itself
npm test                 # 41 tests
npm start                # http://localhost:3000
```
With no keys the app still works: manual form and cost engine, in-memory demo report storage, demo-only email (nothing sent). The page shows the active mode.

## Configure the integrations
1. **Supabase:** create a project, open SQL editor, run `schema.sql`. Set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (Project settings > API). The service-role key is a server secret: never put it in frontend code or commit it. Tables have RLS enabled with no policies, so public keys can read nothing.
2. **OpenAI:** create an API key, set `OPENAI_API_KEY`. Optionally set `OPENAI_MODEL` (default `gpt-4o-mini`; confirm it is available to your account, or pick a model from OpenAI's pricing page).
3. **Resend:** create an API key and verify a sending domain. Set `RESEND_API_KEY` and `EMAIL_FROM` (the default sender only delivers to your own Resend account email).
4. Set `PUBLIC_BASE_URL` to your deployed URL so share links and Open Graph tags are correct (a missing scheme becomes `https://`, and `http://` is upgraded to `https://` for non-local hosts). Without it, links follow `X-Forwarded-Proto`.
5. Behind a proxy or host (Render, Railway, Fly) set `TRUST_PROXY=1` so rate limiting sees real client IPs. `RATE_LIMIT_PER_MIN` (default 20) sets the per-client limit on `POST /api`.

## Test each real integration once (with your keys)
1. Start the app, open the page: the status line should say AI on, storage Supabase, email on.
2. Type a usage description, click "Fill workloads from description": rows should appear with "Guessed by AI" notes.
3. Click "Create share link": open the link in a private window; check your Supabase `reports` table has a row.
4. Enter your email, tick consent, click "Save and email me": check the inbox, and the `leads` table.
5. Paste the share link into a link-preview tool to check the Open Graph preview (see limitation below).

## Update prices
Edit `engine.js`: add a verified entry to the `V` object (model name, input, output, `cacheR` = cached rate / input rate) and the provider's `batchD` if different from 50%, then record the source URL and date in PRICING_SOURCES.md. Add a test, then `npm test`. Never mark a price verified without reading it from the provider's official page.

## Deploy
Any Node host (Render, Railway, Fly.io): build command none, start command `npm start`, add the env vars from `.env.example` in the host's dashboard, then set `PUBLIC_BASE_URL`. Vercel would need the routes converted to serverless functions. The in-memory rate limiter is per instance.

## Known limitations
- Savings come only from prompt caching and batch pricing on verified OpenAI prices. Cache write cost is ignored (slightly overstates cache savings); long-context (>272K input tokens) rates are not modelled.
- Model downgrade and routing are **disabled** (`FEATURES` in `engine.js`) until benchmark evidence exists. Committed capacity (20%) is a hypothetical shown separately and never included in the savings headline.
- Quality tiers (flagship/mid/small) are provisional, not benchmark-backed.
- Open Graph image is SVG, which X and Facebook do not render. A PNG is needed for those platforms.
- Demo storage is lost on restart. Required repo documents (ARCHITECTURE.md, BUILD_LOG.md, RETRO.md, PROMPTS.md, GTM.md etc.), CI workflow and customer interviews are not included yet.
