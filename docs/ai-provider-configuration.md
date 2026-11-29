# PrepAPig AI provider setup (Render)

## Provider flow

AI-generated text is supplementary interpretation of backend-loaded farm data. Deterministic feed forecasts, FCR/ADG, inventory, vaccination schedules, notifications, and financial/standing-value calculations remain authoritative and are not changed by the provider. AI calls are generated only when an existing feature requests analysis; existing owner-scoped cache, source fingerprints, duplicate suppression, and stale-result behavior remain in place.

All AI-assisted features use `backend/services/aiProviderService.js`:

- Feed consumption forecast interpretation, stock coverage, and purchase recommendations.
- Expense analysis and cost-control recommendations.
- Estimated standing-value/profit interpretation.
- Hog market price interpretation.

OpenRouter is the primary provider. Requests use the Chat Completions route, `POST https://openrouter.ai/api/v1/chat/completions`, Bearer authentication, JSON serialization, and `stream: false`. The model value is exactly `@preset/prep-a-pig` (not `@preset/prepapig`); the preset owns model routing and generation defaults. The application does not hardcode or select individual OpenRouter model IDs. Every OpenRouter request sets `provider.max_price.prompt = 0` and `provider.max_price.completion = 0`, requires parameter support, and omits paid tools/web search, temperature, and token-limit overrides. Each feature sends its own response schema.

Gemini code remains only for compatibility when an operator explicitly selects `AI_PROVIDER=gemini`; OpenRouter errors never fall through to Gemini or OpenAI. Centralized requests use bounded per-attempt/overall timeouts, provider error classification, feature-specific response validation, and existing owner-scoped cache, source fingerprints, in-flight deduplication, and database locks. The OpenRouter request path does not consume Gemini usage reservations. AI output remains advisory and is never written to farm records.

## Backend environment variables

Copy `backend/.env.example` as a reference; do not commit a `.env` file. Configure these in Render for the backend service (not the static frontend):

- `AI_PROVIDER=openrouter`
- `OPENROUTER_API_KEY` — set as a Render secret; never paste it into chat, source, logs, or frontend variables.
- `OPENROUTER_BASE_URL=https://openrouter.ai/api/v1`
- `OPENROUTER_MODEL=@preset/prep-a-pig`
- `AI_FALLBACK_PROVIDER=` (keep empty; automatic cross-provider fallback is disabled)
- `AI_REQUEST_TIMEOUT_MS=30000` — per provider-attempt timeout.
- `AI_TOTAL_TIMEOUT_MS=90000` — overall request timeout.
- `AI_MAX_RETRIES=1` — bounded retries after the first attempt; supported range is 0–3.
- `AI_RETRY_BASE_DELAY_MS=400` — exponential-backoff base delay in milliseconds.
- `OPENROUTER_HTTP_REFERER` — optional attribution header; leave empty if no stable public application URL is configured.

Gemini variables are unnecessary unless an operator intentionally sets `AI_PROVIDER=gemini`. OpenAI endpoint/key variables do not select the Reports AI provider and should not be used for this integration.

Other existing backend-required environment variables remain required. Never define any of these credentials as `VITE_*` or expose them in API responses.

## Render steps

1. Open the PrepAPig backend service in Render and select its environment settings.
2. Add the provider variables above. Enter API keys directly into Render's secret-value fields; do not include actual values in repository files or documentation.
3. Confirm the OpenRouter preset `@preset/prep-a-pig` exists in the OpenRouter account associated with the configured key and that its selected providers/models are available to that account.
4. Save the variables. Restart/redeploy the backend only through the approved release process; this repository change does not deploy anything.
5. In a controlled non-production environment, invoke an existing authenticated AI analysis endpoint and inspect sanitized backend events `ai_provider_request_succeeded` and feature-level success logs. The provider event records the resolved model and `latencyMs`, but not credentials or prompt contents. A cache hit may correctly avoid a live provider request; change the test input or use a fresh test owner/scope to exercise provider connectivity.
6. Verify no automatic cross-provider fallback with the mocked backend tests. Do not consume credits to test negative paths.

## Local development

1. In `backend/`, copy `.env.example` to the ignored `.env` and configure the required backend variables, including the OpenRouter secret and Supabase/JWT settings.
2. Run `npm ci` and `npm start` from `backend/` (or the dev script declared in its package manifest).
3. In `frontend/`, set `VITE_API_BASE` to the local backend API origin, then run `npm ci` and `npm run dev`.
4. Keep `OPENROUTER_API_KEY`, Supabase service-role credentials, and JWT secrets out of frontend environment files. Generate each AI analysis manually from its own Reports section.

## Vercel frontend

If the frontend is hosted on Vercel rather than the Render static service, configure only `VITE_API_BASE` and other non-secret client settings. Never create `VITE_OPENROUTER_API_KEY` or expose Supabase service credentials. Vite-prefixed variables are bundled into client-visible code.

## Supabase governance

`backend/config/migrations/20261127_ai_analysis_governance.sql` defines the provider-neutral `ai_analysis_cache`/`ai_analysis_locks` tables and their lock RPCs, plus the Gemini-only `gemini_api_usage` table and `reserve_gemini_api_request`. OpenRouter uses the shared cache, fingerprint, in-flight deduplication, database lock, and authenticated route rate limits, but it does not call or increment the Gemini usage reservation. No new migration is required for provider selection alone.

A read-only staging inspection found all three governance tables and all three functions. The AI tables had RLS enabled; `service_role` could execute the functions while `anon` and `authenticated` could not. The staging migration ledger did not list the AI governance migration even though its objects were present; do not blindly reapply it. No migration or database write was performed.

The same staging inspection raised a critical advisory that RLS is disabled on several application tables, including `expenses`, `pig_batches`, `feed_records`, and `vaccination_records`. This task did not change those policies: enabling RLS without matching policies can block application access. Review this separate issue with the database owner before acting.


- HTTP 400/422: invalid request/schema; do not retry permanent request errors.
- HTTP 401/403: authentication/permission failure; do not retry.
- HTTP 402: billing/credit restriction; do not retry or switch providers.
- HTTP 404: unavailable endpoint/preset; do not retry.
- HTTP 429, temporary 5xx, network failures, and timeouts: bounded retries with backoff; no cross-provider fallback.
- Malformed, empty, truncated, extra-field, wrong-type, or invalid-enum JSON is rejected by feature-specific validation. Strict-schema incompatibility may use JSON-object mode only if the original feature validator accepts the response.
- Caller cancellation stops retries. Credentials, raw provider response bodies, and farm prompts are excluded from provider logs.

## Rollback

To intentionally use Gemini, set `AI_PROVIDER=gemini` and configure `GEMINI_API_KEY`; this changes the primary provider and does not create an automatic fallback. The existing OpenRouter route and price cap are used only when OpenRouter is selected. Restart/redeploy only through the approved release process. Existing `OPENAI_BASE_URL`, `OPENAI_API_KEY`, and `OPENAI_MODEL` variables do not select the centralized Reports provider.

## Verification limits

Automated tests use synthetic keys and mocked provider responses. A live OpenRouter authentication/preset request must be verified separately in an environment where `OPENROUTER_API_KEY` is configured; local implementation and mocked tests do not prove that the remote preset is active or funded.
