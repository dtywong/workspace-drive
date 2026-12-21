function invalid() {
  throw Object.assign(new Error('請檢查用量欄位、百分比與重置時間。'), { status: 400 });
}
function number(value, max, whole = false) {
  if (value == null) return null;
  if (!Number.isFinite(value) || value < 0 || value > max || (whole && !Number.isSafeInteger(value))) invalid();
  return value;
}
export function usage(store) {
  return store.getSetting('usage') ?? {
    plan: null, weekly: null, resetAt: null, extra: null, remaining: null, updatedAt: null
  };
}
export function saveUsage(store, data, auto = false) {
  const old = usage(store);
  if (data.plan != null && (typeof data.plan !== 'string' || data.plan.length > 48)) invalid();
  const stamp = Date.now();
  const fields = {
    plan: data.plan?.trim() || null,
    weekly: number(data.weekly, 100),
    resetAt: number(data.resetAt, 8.64e15, true)
  };
  if (auto && (fields.weekly == null || !fields.resetAt || !fields.plan)) invalid();
  const next = {
    ...fields, updatedAt: stamp, source: auto ? 'codex' : 'manual',
    extra: auto ? old.extra : number(data.extra, 100),
    remaining: auto ? old.remaining : number(data.remaining, Number.MAX_SAFE_INTEGER, true),
    extraUpdatedAt: old.extraUpdatedAt || null
  };
  if (old.extra !== next.extra || old.remaining !== next.remaining) next.extraUpdatedAt = stamp;
  store.setSetting('usage', next);
  return next;
}
// Only the weekly subscription bucket is meaningful here. Credits are not tokens.
export function importWeekly(store, bucket) {
  if (!bucket || bucket.limitId !== 'codex') invalid();
  const weekly = [bucket.primary, bucket.secondary].find(w => w?.windowDurationMins === 10080);
  if (!weekly || !Number.isSafeInteger(weekly.resetsAt) || weekly.resetsAt * 1000 <= Date.now()) invalid();
  return saveUsage(store, { plan: bucket.planType, weekly: weekly.usedPercent, resetAt: weekly.resetsAt * 1000 }, true);
}
