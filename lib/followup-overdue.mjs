import { businessDayDistance, normalizeDateOnly } from "./date-only.mjs";

// A subsequent follow-up replaces the original solution deadline as the clock
// origin. No-date auto-archive qualification is handled before this calculation.
export function latestFollowupDate(item) {
  const dates = (item.followUps ?? []).map(entry => normalizeDateOnly(entry.time)).filter(Boolean);
  return dates.length ? dates.sort().at(-1) : normalizeDateOnly(item.firstTime);
}

export function followupOverdueDays(item, today = new Date()) {
  return businessDayDistance(latestFollowupDate(item), today);
}
