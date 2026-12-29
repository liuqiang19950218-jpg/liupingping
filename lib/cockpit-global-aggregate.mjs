import { isCurrentOpenProblem } from "./current-open-problems.mjs";
import { businessDayDistance } from "./date-only.mjs";
import { isSettled, isUnreconciled, isUnsettled, settlementRate } from "./reconciliation-settlement-status.mjs";
import { MATERIALS, isCollected, isSpdCollected, materialValue } from "./dashboard-special-data.ts";

const asMoney = (value) => {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? number : 0;
};
const sum = (rows, get) => rows.reduce((total, row) => total + get(row), 0);
const categories = [
  { name: "在途金额", color: "#2c78f6", key: "transit" },
  { name: "退票金额", color: "#18b79b", key: "returned" },
  { name: "丢票金额", color: "#f7af2d", key: "lost" },
  { name: "仪器设备", color: "#8d70e8", key: "instrument" },
  { name: "其他", color: "#5aaeea", key: "other" },
];

export function canUseCockpitFilters(auth, filters) {
  if (auth.accountType === "ADMIN_ACCOUNT") return true;
  return auth.regionScope?.kind === "SELECTED" &&
    (filters.region === "全部" || auth.regionScope.regions.includes(filters.region));
}

// The caller supplies SQL-scoped rows: dashboard ALL, management cockpit session scope.
// Customer-level values stay inside this server function; only aggregates leave.
export function aggregateCockpit({ reconciliations, differences, followups, materials, regionNames, filters, customerScope = /** @type {string[] | null} */ (null), onEligible = (_rows) => {} }) {
  const differenceById = new Map();
  for (const item of differences) {
    const list = differenceById.get(item.reconciliationId) ?? [];
    list.push(item);
    differenceById.set(item.reconciliationId, list);
  }
  const followupById = new Map(followups.map((item) => [item.reconciliationId, item]));
  const materialById = new Map();
  for (const item of materials) {
    if (!item.reconciliationId) continue;
    const list = materialById.get(item.reconciliationId) ?? [];
    list.push(item);
    materialById.set(item.reconciliationId, list);
  }
  const rows = reconciliations.map((item) => {
    const detail = differenceById.get(item.id) ?? [];
    const amount = (...names) => sum(detail.filter((entry) => names.includes(entry.category)), (entry) => asMoney(entry.differenceAmount));
    const followup = followupById.get(item.id);
    const material = materialById.get(item.id) ?? [];
    return {
      id: item.id,
      region: item.region ?? "未填写",
      accountSet: item.accountSet ?? "未填写账套",
      owner: item.ownerName ?? "未填写",
      customer: item.customer ?? "未填写客户名称",
      reconciliationStatus: item.reconciliationStatus ?? "未对账",
      reconciliationDifference: item.reconciliationDifference,
      companyReceivable: asMoney(item.companyReceivable),
      difference: asMoney(item.reconciliationDifference),
      adjustment: asMoney(item.adjustmentAmount),
      badDebt: asMoney(item.badDebtAmount),
      solution: item.solution ?? "",
      solutionDate: item.solutionDate ?? "",
      manualResolutionStatus: item.manualResolutionStatus,
      archiveResolved: item.archiveResolved,
      hasSolutionDate: item.hasSolutionDate,
      openProblem: item.openProblem,
      followupOverdue: item.followupOverdue,
      followStatus: followup?.followStatus ?? "",
      latestFollowUpAt: followup?.latestEvent?.occurredAt ?? item.solutionDate ?? "",
      transit: amount("transit"),
      returned: amount("returned", "returned_invoice"),
      lost: amount("lost", "lost_invoice"),
      instrument: amount("instrument", "equipment"),
      other: amount("otherInvoice", "other_with_invoice", "other", "other_without_invoice"),
      replied: material.some((entry) => entry.materialType === "对账函" && String(entry.rawValue ?? "").replace(/\s/g, "") === "已盖章"),
      collected: material.some((entry) => {
        const definition = MATERIALS.find((item) => item.aliases.includes(entry.materialType));
        if (!definition) return false;
        const value = materialValue(entry);
        return definition.kind === "spd" || definition.kind === "stock"
          ? isSpdCollected(value)
          : isCollected(definition.name, value);
      }),
    };
  });

  const base = rows.filter((row) =>
    (filters.region === "全部" || row.region === filters.region) &&
    (filters.accountSet === "全部" || row.accountSet === filters.accountSet) &&
    (filters.owner === "全部" || row.owner === filters.owner) &&
    (!filters.customer || (row.customer.includes(filters.customer) && (!customerScope || customerScope.includes(row.region)))) &&
    (filters.follow === "全部" || row.followStatus === filters.follow),
  );
  const settlementMatch = (row) => filters.cleared === "全部" ||
    (filters.cleared === "已对清" ? isSettled(row) : isUnsettled(row));
  const eligible = base.filter((row) => (isSettled(row) || isUnsettled(row)) && settlementMatch(row));
  onEligible(eligible);
  const pending = base.filter((row) => isCurrentOpenProblem(row) && settlementMatch(row));
  const metricOf = (subset, pendingSubset) => {
    const clear = subset.filter(isSettled).length;
    const unclear = subset.length - clear;
    const reconciliationTotal = sum(subset, (row) => row.companyReceivable);
    const settledReceivable = sum(subset.filter(isSettled), (row) => row.companyReceivable);
    const pendingConfirmation = sum(subset.filter(isUnsettled), (row) => Math.abs(row.companyReceivable));
    return {
      total: subset.length,
      clear,
      unclear,
      rate: settlementRate({ settled: clear, unsettled: unclear }),
      reconciliationTotal,
      settledReceivable,
      amountRate: settledReceivable / Math.max(reconciliationTotal, 1) * 100,
      pendingConfirmation,
      unsettledDifferenceAmount: sum(subset.filter(isUnsettled), (row) => Math.abs(row.difference)),
      unresolved: sum(pendingSubset, (row) => Math.abs(row.difference)),
      adjustmentAmount: sum(subset, (row) => Math.abs(row.adjustment)),
      badDebtAmount: sum(subset, (row) => Math.abs(row.badDebt)),
      lostInvoiceAmount: sum(subset, (row) => Math.abs(row.lost)),
    };
  };
  const metrics = { ...metricOf(eligible, pending),
    unaccounted: base.filter(isUnreconciled).length,
    allCustomerCount: base.length,
  };
  const regions = [...new Set([...regionNames, ...base.map((row) => row.region)])]
    .filter((name) => filters.region === "全部" || name === filters.region)
    .map((name) => {
      const subset = eligible.filter((row) => row.region === name);
      const sourceSubset = base.filter((row) => row.region === name);
      const pendingSubset = pending.filter((row) => row.region === name);
      const overdue = pendingSubset.filter((row) => followupById.get(row.id)?.latestEvent?.occurredAt
        ? (businessDayDistance(row.latestFollowUpAt) ?? 0) > 7
        : row.followupOverdue ?? (businessDayDistance(row.latestFollowUpAt) ?? 0) > 7);
      const materialCollectedCount = subset.filter((row) => row.collected).length;
      return {
        region: name,
        customerCount: subset.length,
        allCustomerCount: sourceSubset.length,
        settledCount: subset.filter(isSettled).length,
        unsettledCount: subset.filter(isUnsettled).length,
        unreconciledCount: sourceSubset.filter(isUnreconciled).length,
        companyReceivable: sum(subset, (row) => row.companyReceivable),
        unreconciledAmount: sum(sourceSubset.filter(isUnreconciled), (row) => Math.abs(row.companyReceivable)),
        effectiveReplyCount: subset.filter((row) => row.replied).length,
        materialCollectedCount,
        materialCollectionRate: subset.length ? (materialCollectedCount / subset.length) * 100 : 0,
        overdueCustomerCount: overdue.length,
        overdueAmount: sum(overdue, (row) => Math.abs(row.difference)),
        ...metricOf(subset, pendingSubset),
      };
    })
    .sort((left, right) => right.pendingConfirmation - left.pendingConfirmation || left.region.localeCompare(right.region, "zh-CN"));
  const categoryTotals = categories.map((category) => ({
    name: category.name,
    color: category.color,
    value: sum(eligible, (row) => row[category.key]),
  })).filter((category) => category.value);
  return { metrics, regions, categories: categoryTotals, options: { accountSets: [...new Set(rows.filter((row) => isSettled(row) || isUnsettled(row)).map((row) => row.accountSet))], owners: [...new Set(rows.filter((row) => isSettled(row) || isUnsettled(row)).map((row) => row.owner))] } };
}
