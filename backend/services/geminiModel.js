const DEFAULT_GEMINI_MODEL = 'gemma-4-31b-it';

export const getGeminiModel = (value = process.env.GEMINI_MODEL) => {
  const configuredModel = String(value || '').trim();
  return configuredModel || DEFAULT_GEMINI_MODEL;
};
