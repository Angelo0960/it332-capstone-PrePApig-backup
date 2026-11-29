# PrepAPig AI provider setup (Render)

## Provider flow

AI-generated text is supplementary interpretation of backend-loaded farm data. Deterministic feed forecasts, FCR/ADG, inventory, vaccination schedules, notifications, and financial/standing-value calculations remain authoritative and are not changed by the provider. AI calls are generated only when an existing feature requests analysis; existing owner-scoped cache, source fingerprints, duplicate suppression, and stale-result behavior remain in place.

All AI-assisted features use `backend/services/aiProviderService.js`:

- Feed consumption forecast interpretation, stock coverage, and purchase recommendations.
- Expense analysis and cost-control recommendations.
- Estimated standing-value/profit interpretation.
- Hog market price interpretation.

OpenRouter is the default primary provider. Requests use the OpenAI-compatible Chat Completions route, `POST https://openrouter.ai/api/v1/chat/completions`, Bearer authentication, JSON serialization, and `stream: false`. The default model value is exactly `@preset/prep-a-pig` (not `@preset/prepapig`). Configure the preset in OpenRouter to own model routing, internal model fallbacks, provider preferences, shared system instructions, and generation defaults. The application does not hardcode or select individual OpenRouter model IDs and does not send temperature/token-limit overrides. Feature-specific JSON response formats and tools are supplied only where required by the existing feature contract.

Gemini is an optional fallback. The centralized service applies bounded retries, exponential backoff, per-attempt and overall timeouts, provider error classification, and response checks. OpenRouter failures can fall through to Gemini when configured; Gemini requests still pass through PrepAPig's existing usage governance. If both providers fail, existing route-level safe errors and local/source-based results remain available; no AI output is written to farm records.

## Backend environment variables

Copy `backend/.env.example` as a reference; do not commit a `.env` file. Configure these in Render for the backend service (not the static frontend):

- `AI_PROVIDER=openrouter`
- `OPENROUTER_API_KEY` — set as a Render secret; never paste it into chat, source, logs, or frontend variables.
- `OPENROUTER_BASE_URL=https://openrouter.ai/api/v1`
- `OPENROUTER_MODEL=@preset/prep-a-pig`
- `AI_FALLBACK_PROVIDER=gemini` (optional; leave unset to disable fallback)
- `GEMINI_API_KEY` (required only when Gemini fallback is enabled)
- `GEMINI_MODEL` (optional; defaults to the backend's existing Gemini model)
- `AI_REQUEST_TIMEOUT_MS=30000` — per provider-attempt timeout.
- `AI_TOTAL_TIMEOUT_MS=90000` — overall primary-plus-fallback timeout.
- `AI_MAX_RETRIES=1` — retries after the first attempt; supported range is 0–3.
- `AI_RETRY_BASE_DELAY_MS=400` — exponential-backoff base delay in milliseconds.
- `OPENROUTER_HTTP_REFERER` — optional attribution header; leave empty if no stable public application URL is configured.

Other existing backend-required environment variables remain required. Never define any of these credentials as `VITE_*` or expose them in API responses.

## Render steps

1. Open the PrepAPig backend service in Render and select its environment settings.
2. Add the provider variables above. Enter API keys directly into Render's secret-value fields; do not include actual values in repository files or documentation.
3. Confirm the OpenRouter preset `@preset/prep-a-pig` exists in the OpenRouter account associated with the configured key and that its selected providers/models are available to that account.
4. Save the variables. Restart/redeploy the backend only through the approved release process; this repository change does not deploy anything.
5. In a controlled non-production environment, invoke an existing authenticated AI analysis endpoint and inspect sanitized backend events `ai_provider_request_succeeded` and feature-level success logs. The provider event records the resolved model and `latencyMs`, but not credentials or prompt contents. A cache hit may correctly avoid a live provider request; change the test input or use a fresh test owner/scope to exercise provider connectivity.
6. Verify a controlled Gemini fallback with mocked OpenRouter failure in automated tests. Do not consume credits to test negative paths.

## Error and response behavior

- HTTP 400/422: invalid generated request/schema; do not retry that upstream request. A configured Gemini fallback may be attempted.
- HTTP 401/403: authentication/permission failure; do not retry upstream, but attempt configured Gemini fallback.
- HTTP 402: credits/billing unavailable; retry only when the response indicates a transient in-flight budget condition; otherwise attempt configured Gemini fallback.
- HTTP 404: endpoint/preset not found; do not retry the same URL; attempt configured Gemini fallback.
- HTTP 408/429/5xx, network failures, and attempt timeouts: bounded retry with exponential backoff, then configured fallback.
- Malformed/empty responses: retry a bounded number of times where the response is retryable; module-level schema validation rejects incomplete or incorrectly typed JSON before it is returned to the frontend.
- Caller cancellation stops retries/fallback. Credentials, raw provider response bodies, and farm prompts are excluded from provider logs.

## Rollback

To disable OpenRouter without code changes, set `AI_PROVIDER=gemini` and configure `GEMINI_API_KEY`, or set `AI_FALLBACK_PROVIDER` empty to stop using Gemini as a fallback. Restart/redeploy the backend through the approved release process. Existing `OPENAI_BASE_URL`, `OPENAI_API_KEY`, and `OPENAI_MODEL` variables do not select providers in the centralized implementation.

## Verification limits

Automated tests use synthetic keys and mocked provider responses. A live OpenRouter authentication/preset request must be verified separately in an environment where `OPENROUTER_API_KEY` is configured; local implementation and mocked tests do not prove that the remote preset is active or funded.
