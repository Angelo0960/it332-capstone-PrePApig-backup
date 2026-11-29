# AI provider configuration

PrepAPig now sends AI-assisted interpretations through the centralized provider service. Configure OpenRouter as the primary provider and Gemini as an optional fallback using the backend-only variables documented in [AI provider configuration](ai-provider-configuration.md).

The OpenRouter request is sent to `POST https://openrouter.ai/api/v1/chat/completions` using Bearer authentication and a JSON-serialized body. `OPENROUTER_MODEL` defaults to the exact preset `@preset/prep-a-pig`; the preset owns model routing, provider preferences, model fallbacks, shared prompt settings, and generation defaults. PrepAPig adds only the module's supplied prompt, the required structured-response format, and any feature-specific tools.

`OPENAI_BASE_URL`, `OPENAI_API_KEY`, and `OPENAI_MODEL` no longer select an AI provider. Set `AI_PROVIDER` and `AI_FALLBACK_PROVIDER` explicitly instead. Do not place credentials in frontend variables or commit them.