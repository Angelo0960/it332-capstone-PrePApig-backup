import express from 'express';
import { CALACA_FACEBOOK_PRICE_POINT, fetchBatangasPigPrice } from '../services/pigPriceScraper.js';
import { generatePigPriceAnalysis } from '../services/pigPriceAiService.js';
import { forecastPigMarketPrices } from '../services/pigMarketForecastService.js';
import {
  DEFAULT_LOCATIONS,
  getLatestPigMarketPrices,
  refreshPigMarketPrices,
} from '../services/pigMarketPriceHistoryService.js';
import { authMiddleware } from '../middlewares/authMiddleware.js';
import { getAiProviderConfig, getAiProviderCacheModel } from '../services/aiProviderService.js';
import { runCachedAiAnalysis, getAiErrorHttpStatus } from '../services/aiGovernanceService.js';

import { rateLimit } from '../middlewares/rateLimit.js';

const marketPriceRouter = express.Router();

marketPriceRouter.get('/pigs', rateLimit({ limit: 60, windowMs: 60000 }), async (_req, res) => {
  let result;
  try {
    result = await fetchBatangasPigPrice();
  } catch (error) {
    result = {
      success: true,
      data: null,
      priceSourceLocations: DEFAULT_LOCATIONS,
      pricePoints: [CALACA_FACEBOOK_PRICE_POINT],
      basis: [],
      limitations: ['The provincial reference source is temporarily unavailable.'],
      sourceError: 'Provincial pig-price reference is temporarily unavailable',
    };
    console.warn(JSON.stringify({ event: 'provincial_pig_price_source_failed', message: String(error.message || error).slice(0, 240) }));
  }
  result.pricePoints = [CALACA_FACEBOOK_PRICE_POINT, ...(result.provinceBenchmarks || [])];
  result.facebookSearchError = 'External web search is disabled; the Calaca screenshot reference is unverified and province records remain separate.';
  res.status(200).json(result);
});

marketPriceRouter.get('/history', authMiddleware, rateLimit({ limit: 30, windowMs: 60000, key: (req) => req.user.id }), async (req, res) => {
  try {
    const requested = String(req.query.locations || '').split(',').map((value) => value.trim()).filter(Boolean);
    const locations = (requested.length ? requested : DEFAULT_LOCATIONS).slice(0, 10);
    const rows = await getLatestPigMarketPrices({ locations, from: req.query.from, to: req.query.to, limit: req.query.limit });
    res.json({ success: true, locations, rows });
  } catch (error) {
    console.error(JSON.stringify({ event: 'pig_market_history_failed', requestId: req.requestId, message: error.message }));
    res.status(502).json({ success: false, message: 'Pig market price history is unavailable', requestId: req.requestId });
  }
});

marketPriceRouter.post('/refresh', authMiddleware, rateLimit({ limit: 2, windowMs: 3600000, key: (req) => req.user.id }), async (req, res) => {
  try {
    const requested = Array.isArray(req.body?.locations) && req.body.locations.length ? req.body.locations : DEFAULT_LOCATIONS;
    const locations = [...new Set(requested)].filter((location) => typeof location === 'string' && location.trim()).slice(0, 10);
    const result = await refreshPigMarketPrices({ locations });
    res.json(result);
  } catch (error) {
    console.error(JSON.stringify({ event: 'pig_market_refresh_failed', requestId: req.requestId, message: error.message }));
    res.status(502).json({ success: false, message: 'Pig market price refresh failed', requestId: req.requestId });
  }
});

marketPriceRouter.get('/forecast', authMiddleware, rateLimit({ limit: 20, windowMs: 60000, key: (req) => req.user.id }), async (req, res) => {
  try {
    const requested = String(req.query.locations || '').split(',').map((value) => value.trim()).filter(Boolean);
    const locations = (requested.length ? requested : DEFAULT_LOCATIONS).slice(0, 10);
    const result = await forecastPigMarketPrices({ locations, horizonWeeks: req.query.horizon_weeks });
    res.json(result);
  } catch (error) {
    console.error(JSON.stringify({ event: 'pig_market_forecast_failed', requestId: req.requestId, message: error.message }));
    res.status(502).json({ success: false, message: 'Pig market forecast is unavailable', requestId: req.requestId });
  }
});

marketPriceRouter.post('/pigs/ai-analysis', authMiddleware, rateLimit({ limit: 5, windowMs: 600000, key: (req) => req.user.id }), async (req, res) => {
  // Keep the request aligned with the configured bounded overall AI timeout.
  req.setTimeout(90_000);
  try {
    if (req.body?.locations !== undefined && (!Array.isArray(req.body.locations) || req.body.locations.length > 20 || req.body.locations.some((location) => typeof location !== 'string' || !location.trim() || location.length > 100))) {
      return res.status(400).json({ success: false, message: 'locations must contain at most 20 non-empty strings of up to 100 characters' });
    }
    let priceData;
    try {
      priceData = await fetchBatangasPigPrice();
    } catch {
      console.warn(JSON.stringify({ event: 'pig_price_ai_source_unavailable', requestId: req.requestId || null }));
      return res.status(200).json({
        success: true,
        available: false,
        message: 'Verified official hog-price records are temporarily unavailable.',
        pricePoints: [CALACA_FACEBOOK_PRICE_POINT],
        limitations: ['The Calaca screenshot is user-provided and unverified; no AI interpretation was generated.'],
      });
    }
    const locations = Array.isArray(req.body?.locations) && req.body.locations.length > 0
      ? req.body.locations
      : DEFAULT_LOCATIONS;
    const verifiedPricePoints = (priceData.provinceBenchmarks || []).filter((point) => (
      point.sourceType === 'official_statistic'
      && point.sourceKind === 'official_statistic'
      && point.verificationStatus === 'official_source'
    ));
    if (!verifiedPricePoints.length || !priceData.data) {
      return res.status(200).json({
        success: true,
        available: false,
        message: 'No verified official hog-price records are available for interpretation.',
        pricePoints: [CALACA_FACEBOOK_PRICE_POINT, ...verifiedPricePoints],
        limitations: ['The Calaca screenshot is user-provided and unverified; province references are not municipality-level buyer offers.'],
      });
    }
    const providerConfig = getAiProviderConfig();
    const cacheModel = getAiProviderCacheModel();
    const configuredModel = providerConfig.provider === 'openrouter' ? providerConfig.openRouterModel : cacheModel;
    console.log(JSON.stringify({
      event: 'pig_price_ai_started',
      requestId: req.requestId,
      provider: providerConfig.provider,
      model: configuredModel,
    }));

    const provincialReference = {
      location: priceData.data.location,
      period: priceData.data.period,
      pricePhpPerKg: priceData.data.pricePhpPerKg,
      unit: priceData.data.unit,
    };
    const localPricePoints = [CALACA_FACEBOOK_PRICE_POINT, ...verifiedPricePoints];

    const result = await runCachedAiAnalysis({
      ownerId: req.user.id,
      feature: 'pig_price_analysis',
      model: cacheModel,
      cacheScope: [...locations].sort((a, b) => a.localeCompare(b)).join('|'),
      promptVersion: 'pig-price-analysis-v4-official-records-no-search',
      sourceData: { locations, provincialReference, localPricePoints },
      generate: () => generatePigPriceAnalysis({ locations, provincialReference, localPricePoints }),
    });
    result.pricePoints = [CALACA_FACEBOOK_PRICE_POINT, ...verifiedPricePoints];
    result.sources = [...new Map([
      ...(result.sources || []),
      ...verifiedPricePoints.map((point) => ({ title: point.source, url: point.sourceUrl })),
    ].filter((source) => source?.url).map((source) => [source.url, source])).values()];

    console.log(JSON.stringify({
      event: 'pig_price_ai_succeeded',
      requestId: req.requestId,
      provider: result.provider,
      model: result.model,
      cacheState: result.cacheMetadata?.state || 'uncached',
      errorCategory: result.cacheMetadata?.error?.category || null,
      pricePointCount: result.pricePoints?.length || 0,
      sourceCount: result.sources?.length || 0,
    }));
    res.status(200).json(result);
  } catch (error) {
    const rawMessage = String(error.message || '');
    console.error(JSON.stringify({
      event: 'pig_price_ai_failed',
      requestId: req.requestId,
      category: error.category || 'provider_error',
      provider: error.provider || getAiProviderConfig().provider,
      model: error.model || getAiProviderCacheModel(),
      providerStatus: error.providerStatus || null,
    }));
    const isQuotaError = ['quota_rpm', 'quota_daily', 'quota_unknown', 'app_quota_rpm', 'app_quota_daily', 'app_quota_tpm'].includes(error.category);
    const isMissingKey = error.category === 'not_configured' || rawMessage.includes('API key is not configured') || rawMessage.includes('No AI provider is configured');
    const category = error.category || (isMissingKey ? 'not_configured' : isQuotaError ? 'quota_unknown' : 'provider_error');
    const status = getAiErrorHttpStatus(category, 502);
    const message = isMissingKey
      ? 'AI price analysis is not configured on the backend.'
      : error.category ? error.message
      : isQuotaError
        ? 'AI provider quota or credits are unavailable. No automatic provider switch was made. Local reference prices remain available; check the configured OpenRouter account and retry later.'
        : 'AI price analysis is temporarily unavailable. The local reference prices remain available.';
    res.status(status).json({
      success: false,
      message,
      errorCategory: category,
      requestId: req.requestId,
    });
  }
});

export default marketPriceRouter;
