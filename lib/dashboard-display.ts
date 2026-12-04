import { aggregateCockpit } from "./cockpit-global-aggregate.mjs";
import { buildDifferenceAgingBuckets } from "./difference-aging-data";
import type { CockpitRow } from "../app/cockpit-data";
import { isSettled, isUnsettled, settlementRate } from "./reconciliation-settlement-status.mjs";
import { pgSheet, pgSpdSheet, specialData, withSpdSummary } from "./dashboard-special-data";
import type { Reconciliation, MaterialStatus, QuarterDifferenceItem, QuarterFollowupItem, SpdDashboardData } from "./api/reconciliation-api";
function splitResolutionSolution(value: string) {
  const solution = value.trim();
  if (!solution) return { cause: "—", action: "待填写" };
  const causeMatch = solution.match(
    /(?:核心)?原因\s*[：:]\s*([\s\S]*?)(?=(?:措施|解决措施|处理措施|下一步动作)\s*[：:]|$)/,
  );
  const actionMatch = solution.match(
    /(?:措施|解决措施|处理措施|下一步动作)\s*[：:]\s*([\s\S]*)$/,
  );
  if (causeMatch || actionMatch)
    return {
      cause: causeMatch?.[1].trim() || "—",
      action: actionMatch?.[1].trim() || "待填写",
    };
  const parts = solution
    .split(/[；;。]/)
    .map((part) => part.trim())
    .filter(Boolean);
  return {
    cause: parts[0] || "—",
    action: parts.slice(1).join("；") || "待填写",
  };
}


export function buildActionItems(rows: Reconciliation[]) {
  return rows.filter(isUnsettled).map((row, index) => {
    const split = splitResolutionSolution(row.solution ?? "");
    return { id: `action-${index}`, region: row.region || "未填写", customer: row.customer || "—", companyReceivable: row.companyReceivable || "—", cause: split.cause, action: split.action };
  });
}

export function buildGlobalDisplay(rows: Reconciliation[], materials: MaterialStatus[], differences: QuarterDifferenceItem[], spd: SpdDashboardData | null, quarter: string, followups: QuarterFollowupItem[] = []) {
  const special = withSpdSummary(specialData(pgSheet(rows, materials, differences, quarter), pgSpdSheet(spd)), spd);
  // Explicit display projection: never return account books, invoices or attachment keys.
  const settled = rows.filter(isSettled).length;
  const unsettled = rows.filter(isUnsettled).length;
  const summary = aggregateCockpit({ reconciliations: rows, differences, followups, materials, regionNames: [], filters: { region: "全部", accountSet: "全部", owner: "全部", customer: "", cleared: "全部", follow: "全部" } });
  return {
    reconciliation: { settled, unsettled, rate: settlementRate({ settled, unsettled }) },
    metrics: summary.metrics,
    regions: summary.regions,
    special: { collection: special.collection, replyRates: special.replyRates },
  };
}
export type GlobalDisplay = ReturnType<typeof buildGlobalDisplay>;

// Only aggregate aging values leave the server; regional invoice details stay scoped.
export function cockpitAging(rows: Reconciliation[], differences: QuarterDifferenceItem[], quarter: string) {
  const mapped = rows.map((row) => ({
    id: row.id, quarter, region: row.region ?? "", accountSet: row.accountSet ?? "", customer: row.customer ?? "", owner: row.ownerName ?? "",
    filled: true, cleared: row.reconciliationStatus === "已对清", followStatus: "",
    differenceInvoices: differences.filter((item) => item.reconciliationId === row.id).map((item) => ({ category: item.category, invoice: item.invoiceNo ?? "", date: item.invoiceDate ?? "", amount: Number(item.differenceAmount ?? 0), note: item.differenceDescription ?? "" })),
  }));
  return buildDifferenceAgingBuckets(mapped as CockpitRow[], quarter).map(({ details: _details, ...bucket }) => bucket);
}
