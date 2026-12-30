// Text helpers. The web app is English only (since 2.0); t() fills in {placeholders}.

/** `text` with {placeholders} filled in from `vars`. */
export function t(text, vars) {
  return vars ? text.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : text;
}

/**
 * Locale for Intl / toLocale*(): the browser's own English variant, so dates and the first day of the week follow the
 * region (English in Britain writes 15/11/2026, in the US 11/15/2026).
 */
let cached = null;
export const locale = () => {
  if (cached) return cached;
  const regional = (navigator.languages?.length ? navigator.languages : [navigator.language])
    .find((l) => String(l || '').split('-')[0].toLowerCase() === 'en');
  try { cached = Intl.getCanonicalLocales(regional || 'en')[0]; } catch { cached = 'en'; }
  return cached;
};

/** How many calendar days ago (0 today, 1 yesterday). From noon to noon, so a day of 23 or 25 hours still counts as one. */
export function daysAgo(value) {
  const noon = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12).getTime();
  return Math.round((noon(new Date()) - noon(new Date(value))) / 86400000);
}

/** A list date: minutes and hours within a day, then calendar days ("yesterday"), as the headings count them; a date after a week. */
export function formatDate(value) {
  const rtf = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' });
  const d = new Date(value);
  const diff = (d.getTime() - Date.now()) / 1000;
  const abs = Math.abs(diff);
  const days = daysAgo(d);
  if (abs < 60) return rtf.format(Math.round(diff), 'second');
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  if (Math.abs(days) < 7) return rtf.format(-days, 'day');
  return d.toLocaleDateString(locale(), { year: 'numeric', month: 'short', day: 'numeric' });
}
export const fullDate = (v) => new Date(v).toLocaleString(locale());
