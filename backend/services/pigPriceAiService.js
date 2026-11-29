import 'dotenv/config';
import { isIP } from 'node:net';
import { getGeminiModel } from './geminiModel.js';
import { requestAiProvider } from './aiProviderService.js';

export const LIVE_WEIGHT_SEARCH_QUERIES = [
  'magkano ang presyo ng buhay na baboy sa lemery',
  'magkano ang presyo ng buhay na baboy sa calaca',
  'magakano ang presyo ng buhay na baboy sa tuy',
  'magakano ang presyo ng buhay na baboy sa balayan',
  'magkano ang presyo ng buhay na baboy sa lian',
  'magkano ang presyo ng buhay na baboy sa nasugbu',
  'magkano ang presyo ng buhay na baboy sa taal',
];

const parseStructuredAnalysis = (text) => {
  try { return JSON.parse(text); } catch {
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    try { return JSON.parse(jsonMatch[0]); } catch { return null; }
  }
};

const extractText = (payload) => payload?.candidates?.[0]?.content?.parts
  ?.map((part) => part.text || '').join('').trim() || '';

const extractGrounding = (payload) => {
  const chunks = payload?.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
  return chunks
    .map((chunk) => chunk.web)
    .filter((web) => isPublicHttpUrl(web?.uri))
    .map((web) => ({ title: web.title || web.uri, url: web.uri }));
};

const isNonPublicIpv4 = (hostname) => {
  if (isIP(hostname) !== 4) return true;
  const [a, b, c] = hostname.split('.').map(Number);
  const reserved = (a === 192 && b === 0 && (c === 0 || c === 2))
    || (a === 192 && b === 88 && c === 99)
    || (a === 198 && (b === 18 || b === 19 || b === 51))
    || (a === 203 && b === 0 && c === 113);
  return a === 0 || a === 10 || a === 127 || a >= 224 || reserved || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
    || (a === 100 && b >= 64 && b <= 127);
};

const getMappedIpv4 = (hostname) => {
  if (!hostname.startsWith('::ffff:')) return null;
  const suffix = hostname.slice('::ffff:'.length);
  if (isIP(suffix) === 4) return suffix;
  const groups = suffix.split(':');
  if (groups.length !== 2 || groups.some((group) => !/^[\da-f]{1,4}$/i.test(group))) return null;
  const upper = Number.parseInt(groups[0], 16);
  const lower = Number.parseInt(groups[1], 16);
  return [upper >> 8, upper & 255, lower >> 8, lower & 255].join('.');
};

const isPublicHttpUrl = (value) => {
  try {
    const url = new URL(String(value || ''));
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return false;
    const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!hostname || /(^|\.)(localhost|local|internal|test|invalid|example)$/.test(hostname)
      || /(^|\.)example\.(com|net|org)$/.test(hostname)) return false;
    const ipVersion = isIP(hostname);
    if (ipVersion === 4 && isNonPublicIpv4(hostname)) return false;
    if (ipVersion === 6) {
      if (hostname === '::' || hostname === '::1' || /^(fc|fd|fe[89ab]|ff)/i.test(hostname)) return false;
      const mappedIpv4 = getMappedIpv4(hostname);
      if (mappedIpv4 && isNonPublicIpv4(mappedIpv4)) return false;
    }
    return true;
  } catch {
    return false;
  }
};

const isValidPricePeriod = (period) => {
  if (typeof period !== 'string') return false;
  const match = period.match(/^(\d{4})-(\d{2})(?:-(\d{2}))?$/);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = match[3] == null ? null : Number(match[3]);
  if (month < 1 || month > 12) return false;
  if (day == null) return true;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day >= 1 && day <= daysInMonth[month - 1];
};

const isValidLiveweightUnit = (unit) => {
  if (typeof unit !== 'string') return false;
  const normalized = unit.toLowerCase();
  return /php\s*(?:\/|per)\s*kg/.test(normalized)
    && /live\s*weight|liveweight|farm\s*gate|farmgate/.test(normalized);
};

const isValidPricePoint = (point, requestedLocations = null) => point
  && typeof point === 'object'
  && typeof point.location === 'string'
  && (!Array.isArray(requestedLocations) || requestedLocations.includes(point.location))
  && Number.isFinite(Number(point.pricePhpPerKg))
  && Number(point.pricePhpPerKg) > 0
  && isValidLiveweightUnit(point.unit)
  && isValidPricePeriod(point.period)
  && typeof point.source === 'string' && point.source.trim().length > 0
  && isPublicHttpUrl(point.sourceUrl)
  && point.status === 'found';

const isValidPriceAnalysis = (value, requestedLocations = null) => value
  && typeof value === 'object'
  && Array.isArray(value.pricePoints)
  && value.pricePoints.every((point) => isValidPricePoint(point, requestedLocations))
  && value.analytics && typeof value.analytics === 'object'
  && ['descriptive', 'diagnostic', 'prescriptive'].every((key) => typeof value.analytics[key] === 'string')
  && typeof value.analysis === 'string'
  && typeof value.suggestion === 'string'
  && Array.isArray(value.limitations)
  && value.limitations.every((item) => typeof item === 'string');

export const generatePigPriceAnalysis = async ({
  locations = [],
  provincialReference,
  localPricePoints = [],
  webSearchAvailable = false,
  fetchImpl = fetch,
  apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || process.env.GEMINI_KEY || '',
  model = getGeminiModel(),
  requestProvider = requestAiProvider,
}) => {
  const uniqueLocations = [...new Set(locations)].slice(0, 10);
  const searchInstruction = webSearchAvailable
    ? 'Use only the supplied local and provincial reference points. Do not perform additional web searches or claim that you searched.'
    : 'Use the configured provider web-search tool to find current public pig liveweight or farmgate price evidence when available. Do not use private or login-only content.';
  const prompt = [
    'Write for a pig farmer, not a technical analyst. Use simple everyday language, short sentences, and explain any unavoidable market or money term immediately.',
    'Do not use technical model terms, statistical jargon, abbreviations, or unexplained phrases. Clearly separate what the data shows from what the farmer should do next.',
    'You are analyzing pig selling-price options for a farmer near Calaca, Batangas, Philippines.',
    `Search each of these exact Filipino queries separately when provider web search is available: ${JSON.stringify(LIVE_WEIGHT_SEARCH_QUERIES)}.`,
    `Review these requested locations: ${uniqueLocations.join(', ')}.`,
    `${searchInstruction} Use only supported public sources and supplied farm-market data. Do not invent prices, dates, sources, causes, or farm conditions. Separate liveweight/farmgate prices from retail or dressed-meat prices.`,
    'Do not calculate farm profit, revenue, expenses, ROI, break-even, or any other financial result. Interpret only the supplied authoritative calculations and verified market observations.',
    'Separate descriptive analytics (what sourced observations show), diagnostic analytics (source, recency, geography, and coverage limits), and prescriptive analytics (practical checks before selling). Do not restate or calculate prices; the application displays source records separately.',
    'Return valid JSON only in this exact shape:',
    '{"pricePoints":[{"location":"Calaca","pricePhpPerKg":152.5,"unit":"PHP/kg liveweight","period":"YYYY-MM-DD","source":"source name","sourceUrl":"public direct URL","status":"found"}],"analytics":{"descriptive":"supported observation summary","diagnostic":"source and comparison limits","prescriptive":"practical checks before selling"},"analysis":"brief plain-language summary","suggestion":"one next action","limitations":["important limitation"]}',
    'Only include a price point when it has a numeric price, a requested location, a clear liveweight/farmgate basis, a source, and a public direct URL. Omit unsupported locations; do not estimate, average, or invent missing values.',
    `Provincial reference (not Calaca-only): ${JSON.stringify(provincialReference ?? null)}`,
    `Official and user-provided reference points, including source, period, scope, and verification status: ${JSON.stringify(localPricePoints)}`,
  ].join('\n');
  const body = {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    ...(webSearchAvailable ? {} : { tools: [{ google_search: {} }] }),
    generationConfig: { responseMimeType: 'application/json' },
  };
  const result = await requestProvider({
    feature: 'pig_price_analysis',
    model,
    apiKey,
    fetchImpl,
    body,
    validateResponse: (value) => isValidPriceAnalysis(value, uniqueLocations),
    openRouterOptions: webSearchAvailable ? undefined : { tools: [{ type: 'openrouter:web_search' }] },
  });
  const text = extractText(result.payload);
  const structured = parseStructuredAnalysis(text);
  if (!isValidPriceAnalysis(structured, uniqueLocations)) {
    const error = new Error('AI provider returned incomplete structured pig-price analysis.');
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
    locations: uniqueLocations,
    searchQueries: LIVE_WEIGHT_SEARCH_QUERIES,
    pricePoints: structured.pricePoints.filter((point) => isValidPricePoint(point, uniqueLocations)),
    analytics: structured.analytics,
    analysis: structured.analysis,
    suggestion: structured.suggestion || structured.analytics.prescriptive,
    limitations: structured.limitations.slice(0, 8),
    sources: extractGrounding(result.payload),
    generatedAt: new Date().toISOString(),
  };
};

export { extractText, extractGrounding, parseStructuredAnalysis, isValidPriceAnalysis, isPublicHttpUrl };
