import { buildActionItems } from "./dashboard-display";
import { pgSheet, specialData } from "./dashboard-special-data";
import type { MaterialStatus, QuarterDifferenceItem, Reconciliation } from "./api/reconciliation-api";

// Only the two approved lists cross region boundaries. Raw detail APIs retain
// their session scope. Reuse the existing predicates and source row order.
export function buildDashboardCustomerLists(rows: Reconciliation[], materials: MaterialStatus[], differences: QuarterDifferenceItem[], quarter: string) {
  const sheet = pgSheet(rows, materials, differences, quarter);
  const actions = buildActionItems(rows);
  const unaccounted = specialData(sheet).unaccounted;
  return { actions, unaccounted, counts: { actions: actions.length, unaccounted: unaccounted.length } };
}

export type DashboardCustomerLists = ReturnType<typeof buildDashboardCustomerLists>;

export function canDrillCustomerList(isAdmin: boolean, ownRegions: readonly string[], region: string) {
  return isAdmin || ownRegions.includes(region);
}
