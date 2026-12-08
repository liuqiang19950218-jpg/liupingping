import type { AgingBucket, DifferenceAgingDetail } from "./difference-aging-data";
import type { CollectionDrilldown } from "./dashboard-special-data";

export function agingScopeSummary(bucket: AgingBucket, details: DifferenceAgingDetail[] = bucket.details) {
  return {
    globalAmount: bucket.amount, globalCustomerCount: bucket.customerCount,
    ownAmount: details.reduce((sum, row) => sum + row.differenceAmount, 0),
    ownCustomerCount: new Set(details.map((row) => `${row.accountSetId}__${row.customerId}`)).size,
  };
}
export function collectionScopeSummary(data: CollectionDrilldown) {
  const total = data.rows.length;
  const completed = data.rows.filter((row) => row.materialStatus === data.positiveStatus).length;
  return { completed, total, rate: total ? completed / total * 100 : 0 };
}
export const detailScopeLabel = (isAdmin: boolean, regions: string[], subject: string) =>
  isAdmin ? `全区域${subject}明细` : `${regions.join("、") || "当前"}区域可查看明细`;
