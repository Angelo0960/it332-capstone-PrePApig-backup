import 'dotenv/config';
import { getGeminiModel } from './geminiModel.js';
import { requestAiProvider, getAiProviderCacheModel } from './aiProviderService.js';
import { runCachedAiAnalysis } from './aiGovernanceService.js';

const getApiKey = () => process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || process.env.GEMINI_KEY || '';
const extractText = (payload) => payload?.candidates?.[0]?.content?.parts?.map((part) => part.text || '').join('').trim() || '';
const parseJson = (text) => {
  try { return JSON.parse(text); } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try { return JSON.parse(match[0]); } catch { return null; }
  }
};

export const getProfitAnalysisGenerationConfig = () => ({
  responseMimeType: 'application/json',
  responseJsonSchema: {
    type: 'object',
    properties: {
      analysis: { type: 'string' },
      suggestion: { type: 'string' },
      riskLevel: { type: 'string', enum: ['low', 'medium', 'high', 'unknown'] },
      actions: { type: 'array', items: { type: 'string' } },
      limitations: { type: 'array', items: { type: 'string' } },
    },
    required: ['analysis', 'suggestion', 'riskLevel', 'actions', 'limitations'],
  },
  thinkingConfig: { thinkingLevel: 'LOW' },
  maxOutputTokens: 65_536,
});

const validateProfitAnalysis = (structured) => structured
  && typeof structured.analysis === 'string'
  && typeof structured.suggestion === 'string'
  && ['low', 'medium', 'high', 'unknown'].includes(String(structured.riskLevel || '').toLowerCase())
  && Array.isArray(structured.actions)
  && structured.actions.every((item) => typeof item === 'string')
  && Array.isArray(structured.limitations)
  && structured.limitations.every((item) => typeof item === 'string');

const generateProfitAnalysisUncached = async ({ context, fetchImpl = fetch, apiKey = getApiKey(), model = getGeminiModel(), requestProvider = requestAiProvider, requestGemini = null }) => {
  if (requestGemini && !String(apiKey || '').trim()) {
    const error = new Error('Gemini is selected but its API key is not configured.');
    error.category = 'not_configured';
    error.model = model;
    error.provider = 'gemini';
    error.providerCode = 'missing_api_key';
    throw error;
  }
  const prompt = [
    'You are a cautious farm performance advisor. Write in plain language for a pig farmer.',
    'Interpret only the supplied deterministic figures, recorded growth snapshots, recorded expenses, and clearly labeled estimates.',
    'Do not calculate or alter monetary totals, growth rates, age, or estimated profit. Do not invent missing records, costs, prices, growth, revenue, causes, or projections.',
    'Call the result an estimated standing-value margin, not realized profit: standing value minus recorded costs in the selected expense period is not a full lifecycle profit or accounting result.',
    'Discuss recorded weight gain and age only when valid dated snapshots support it. Distinguish measured growth history from auto-calculated feed-based weight updates.',
    'If any costs, price, growth, weight, or batch allocation are incomplete, state that clearly and avoid a confident profitability conclusion.',
    'Return JSON only in this exact shape:',
    '{"analysis":"evidence-based interpretation","suggestion":"specific practical next step","riskLevel":"low|medium|high|unknown","actions":["action"],"limitations":["limitation"]}',
    `Deterministic analysis context: ${JSON.stringify(context)}`,
  ].join('\n');
  const body = {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: getProfitAnalysisGenerationConfig(),
  };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 75_000);
  let result;
  try {
    result = requestGemini
      ? await requestGemini({ model, feature: 'profit_analysis', apiKey, fetchImpl, signal: controller.signal, timeoutMs: 30_000, maxRetries: 1, body })
      : await requestProvider({ feature: 'profit_analysis', model, apiKey, fetchImpl, signal: controller.signal, body, validateResponse: validateProfitAnalysis });
  } catch (error) {
    if (error && typeof error === 'object') {
      error.provider ||= requestGemini ? 'gemini' : 'unknown';
      error.model ||= model;
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
  const payload = result.payload;
  const finishReason = payload?.candidates?.[0]?.finishReason || 'unknown';
  const responseText = extractText(payload);
  const structured = parseJson(responseText);
  if (!validateProfitAnalysis(structured)) {
    const error = new Error(`AI provider returned incomplete structured profit analysis (finish reason: ${finishReason})`);
    error.providerStatus = 200;
    error.providerCode = finishReason;
    error.category = 'provider_error';
    error.provider = result.provider || 'unknown';
    error.model = result.model || payload?.modelVersion || model;
    throw error;
  }
  return {
    success: true,
    provider: result.provider || 'gemini',
    model: result.model || payload?.modelVersion || model,
    latencyMs: result.latencyMs ?? null,
    analysis: structured.analysis,
    suggestion: structured.suggestion,
    riskLevel: String(structured.riskLevel).toLowerCase(),
    actions: structured.actions.slice(0, 5),
    limitations: structured.limitations.slice(0, 6),
    generatedAt: new Date().toISOString(),
  };
};

export const generateProfitAnalysis = async ({ context, ownerId, cacheScope, fetchImpl = fetch, apiKey = getApiKey(), model = getGeminiModel(), requestProvider = requestAiProvider, requestGemini = null }) => {
  if (!ownerId) return generateProfitAnalysisUncached({ context, fetchImpl, apiKey, model, requestProvider, requestGemini });
  return runCachedAiAnalysis({
    ownerId,
    feature: 'profit_analysis',
    model: getAiProviderCacheModel(),
    cacheScope: cacheScope ?? 'profit-analysis',
    promptVersion: 'profit-analysis-v2-central-ai-provider',
    sourceData: context,
    generate: () => generateProfitAnalysisUncached({ context, fetchImpl, apiKey, model, requestProvider, requestGemini }),
  });
};
