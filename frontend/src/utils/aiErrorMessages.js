const AI_ERROR_MESSAGES = Object.freeze({
  quota_rpm: 'AI provider reports that its request rate limit was reached. Wait before trying again.',
  quota_daily: 'AI provider reports that its daily request limit was reached for the configured project.',
  app_quota_rpm: 'PrepAPig reached its own Gemini per-minute safety limit. Wait briefly before trying again.',
  app_quota_daily: 'PrepAPig reached its own Gemini daily safety limit for the current Google project day.',
  app_quota_tpm: 'PrepAPig reached its own Gemini per-minute input-token safety limit. Wait briefly before trying again.',
  quota_unknown: 'AI provider quota is exhausted or unavailable. No automatic retry was made.',
  invalid_request: 'The AI provider rejected the analysis request format. The request was not retried.',
  authentication: 'AI provider authentication failed. Check the backend key configuration.',
  billing: 'AI provider billing or credit restrictions blocked the request. Wait or check the configured provider billing.',
  permission: 'AI provider permission denied. Check the configured project and model access.',
  provider_not_found: 'The configured AI endpoint or preset was not found. Check the backend configuration.',
  timeout: 'AI analysis timed out. Try again later.',
  empty_response: 'The AI provider returned an empty response. Try again later.',
  invalid_json: 'The AI provider returned invalid or incomplete JSON. Try again later.',
  truncated_response: 'AI reply was cut short. Try again.',
  schema_validation: 'The AI provider response did not match the required analysis fields. Try again later.',
  provider_error: 'The AI provider is temporarily unavailable. Try again later.',
  cancelled: 'The AI analysis request was cancelled.',
  network: 'AI provider could not be reached. Check the backend network connection.',
  budget_unavailable: 'AI usage controls are unavailable, so no new provider request was sent.',
  request_in_progress: 'The same analysis is already being generated. Try again shortly.',
  not_configured: 'AI analysis is not configured on the backend.',
  fallback_unavailable: 'AI analysis is temporarily unavailable from both configured providers. Try again later.',
});

export const getAiErrorMessage = (category, fallback) => (
  AI_ERROR_MESSAGES[category] || fallback || 'AI analysis is temporarily unavailable.'
);
