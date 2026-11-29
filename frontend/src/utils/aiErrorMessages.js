const AI_ERROR_MESSAGES = Object.freeze({
  quota_rpm: 'AI provider reports that its request rate limit was reached. Wait before trying again.',
  quota_daily: 'AI provider reports that its daily request limit was reached for the configured project.',
  app_quota_rpm: 'PrepAPig reached its own Gemini per-minute safety limit. Wait briefly before trying again.',
  app_quota_daily: 'PrepAPig reached its own Gemini daily safety limit for the rolling 24-hour window.',
  quota_unknown: 'AI provider quota is exhausted or unavailable. No automatic retry was made.',
  permission: 'AI provider permission denied. Check the configured project and model access.',
  authentication: 'AI provider authentication failed. Check the backend key configuration.',
  network: 'AI provider could not be reached. Check the backend network connection.',
  budget_unavailable: 'AI usage controls are unavailable, so no new provider request was sent.',
  request_in_progress: 'The same analysis is already being generated. Try again shortly.',
  not_configured: 'AI analysis is not configured on the backend.',
});

export const getAiErrorMessage = (category, fallback) => (
  AI_ERROR_MESSAGES[category] || fallback || 'AI analysis is temporarily unavailable.'
);
