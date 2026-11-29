import { generatePigPriceAnalysis, LIVE_WEIGHT_SEARCH_QUERIES } from './pigPriceAiService.js';
export { generatePigPriceAnalysis, LIVE_WEIGHT_SEARCH_QUERIES };

// Backward-compatible import path; provider selection is centralized.
export const extractText = (payload) => payload?.candidates?.[0]?.content?.parts
  ?.map((part) => part.text || '').join('').trim() || '';

export const extractGrounding = (payload) => (payload?.candidates?.[0]?.groundingMetadata?.groundingChunks || [])
  .map((chunk) => chunk.web)
  .filter((web) => web?.uri)
  .map((web) => ({ title: web.title || web.uri, url: web.uri }));