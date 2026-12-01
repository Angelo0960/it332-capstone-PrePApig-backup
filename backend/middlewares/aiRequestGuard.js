// Shared per-owner guard for report AI routes. Process-local; no database changes.
export const createAiRequestGuard = ({ cooldownMs = 60_000, now = Date.now } = {}) => {
  const entries = new Map();

  return (req, res, next) => {
    const time = now();
    for (const [key, value] of entries) {
      if (!value.active && value.until <= time) entries.delete(key);
    }

    const key = req.user.id;
    const previous = entries.get(key);
    if (previous || entries.size >= 10_000) {
      const seconds = previous?.active
        ? Math.ceil(cooldownMs / 1000)
        : Math.max(1, Math.ceil(((previous?.until || time + cooldownMs) - time) / 1000));
      res.set('Retry-After', String(seconds));
      return res.status(429).json({
        success: false,
        errorCategory: previous?.active ? 'request_in_progress' : 'quota_rpm',
        message: `Wait ${seconds} seconds before requesting another AI analysis.`,
        retryAfterSeconds: seconds,
      });
    }

    const entry = { active: true, until: Number.POSITIVE_INFINITY };
    entries.set(key, entry);
    const finish = () => {
      if (!entry.active) return;
      entry.active = false;
      entry.until = now() + cooldownMs;
    };
    res.once('finish', finish);
    res.once('close', finish);
    next();
  };
};

export const reportAiRequestGuard = createAiRequestGuard();
