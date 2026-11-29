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

const validateExpenseAnalysis = (value) => value
  && typeof value === 'object'
  && typeof value.analysis === 'string'
  && typeof value.suggestion === 'string'
  && ['low', 'medium', 'high', 'unknown'].includes(String(value.riskLevel || '').toLowerCase())
  && Array.isArray(value.actions)
  && value.actions.every((item) => typeof item === 'string')
  && Array.isArray(value.limitations)
  && value.limitations.every((item) => typeof item === 'string');

const generateExpenseAnalysisUncached = async ({ summary, fetchImpl = fetch, apiKey = getApiKey(), model = getGeminiModel(), requestProvider = requestAiProvider }) => {
  const prompt = [
    'Write for a pig farmer using simple everyday language. Use short sentences and explain any unavoidable expense or financial term immediately.',
    'Do not use technical model terms, statistical jargon, abbreviations, or unexplained phrases. Clearly say what the farmer should do next.',
    'You are a farm-cost planning advisor reviewing recorded pig-farm expenses.',
    'Use only the supplied recorded expense totals and categories. Do not invent costs, revenue, prices, causes, or operational facts.',
    'Explain which expense categories contribute most, identify concentration or unusually large categories only when supported by the supplied percentages, and suggest practical cost-control or recordkeeping actions.',
    'Keep recorded expenses separate from feed usage and current-price estimates. Do not treat estimates as recorded expenses.',
    'Return JSON only in this exact shape:',
    '{"analysis":"short evidence-based analysis","suggestion":"specific actionable suggestion","riskLevel":"low|medium|high|unknown","actions":["action"],"limitations":["limitation"]}',
    `Recorded expense summary: ${JSON.stringify(summary)}`,
  ].join('\n');
  const result = await requestProvider({
    feature: 'expense_analysis',
    model,
    apiKey,
    fetchImpl,
    validateResponse: validateExpenseAnalysis,
    body: {
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: 'application/json' },
    },
  });
  const structured = parseJson(extractText(result.payload));
  if (!validateExpenseAnalysis(structured)) {
    const error = new Error('AI provider returned incomplete structured expense analysis.');
    error.category = 'provider_error';
    error.provider = result.provider;
    error.model = result.model;
    throw error;
  }
  return {
    success: true,
    provider: result.provider,
    model: result.model,
    latencyMs: result.latencyMs ?? null,
    analysis: structured.analysis,
    suggestion: structured.suggestion,
    riskLevel: String(structured.riskLevel).toLowerCase(),
    actions: structured.actions.slice(0, 5),
    limitations: structured.limitations.slice(0, 6),
    generatedAt: new Date().toISOString(),
  };
};

export const generateExpenseAnalysis = async ({ summary, ownerId, cacheScope, fetchImpl = fetch, apiKey = getApiKey(), model = getGeminiModel(), requestProvider = requestAiProvider }) => {
  if (!ownerId) return generateExpenseAnalysisUncached({ summary, fetchImpl, apiKey, model, requestProvider });
  return runCachedAiAnalysis({
    ownerId,
    feature: 'expense_analysis',
    model: getAiProviderCacheModel(),
    cacheScope: cacheScope ?? 'expense-summary',
    promptVersion: 'expense-analysis-v2-central-ai-provider',
    sourceData: summary,
    generate: () => generateExpenseAnalysisUncached({ summary, fetchImpl, apiKey, model, requestProvider }),
  });
};

export { extractText, parseJson, validateExpenseAnalysis };
