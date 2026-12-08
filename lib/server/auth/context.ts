export const REGION_ACCOUNTS = [
  ["REGION_YANCHENG", "盐城"], ["REGION_NANJING", "南京"], ["REGION_NANTONG", "南通"],
  ["REGION_SUZHOU", "苏州"], ["REGION_WUXI", "无锡"], ["REGION_BLOOD_STATION", "血站"],
  ["REGION_LIANYUNGANG", "连云港"], ["REGION_SUQIAN", "宿迁"], ["REGION_HUAIAN", "淮安"],
  ["REGION_YANGZHOU", "扬州"], ["REGION_CHANGZHOU", "常州"], ["REGION_ZHENJIANG", "镇江"],
  ["REGION_TAIZHOU", "泰州"], ["REGION_XUZHOU", "徐州"],
] as const;

export const ADMIN_ACCOUNT_ID = "ADMIN";
export type AccountType = "REGION_ACCOUNT" | "ADMIN_ACCOUNT";
export type RegionScope = { kind: "ALL" } | { kind: "SELECTED"; regions: readonly string[] };
// Only these two modules are server-defined all-region *read* exceptions.
// A request body, query parameter, cookie, or client-provided scope can never
// add a module to this list or turn a regional account into an all-region writer.
export type BusinessModule = "global_reconciliation_dashboard" | "global_spd_dashboard" | "quarterly_detail" | "unresolved_followup" | "management_cockpit" | "problem_dashboard" | "data_import" | "account_management";
export type AuthContext = { accountId: string; accountName: string; accountType: AccountType; regionScope: RegionScope; sessionId: string; authenticated: true; };

export function isRegionAccountId(value: string): value is typeof REGION_ACCOUNTS[number][0] {
  return REGION_ACCOUNTS.some(([accountId]) => accountId === value);
}

export function accountRegion(accountId: string): string | null {
  return REGION_ACCOUNTS.find(([id]) => id === accountId)?.[1] ?? null;
}

export function readScope(context: AuthContext, module: BusinessModule): RegionScope {
  if (module === "global_reconciliation_dashboard" || module === "global_spd_dashboard") return { kind: "ALL" };
  return context.accountType === "ADMIN_ACCOUNT" ? { kind: "ALL" } : context.regionScope;
}

export function canReadModule(context: AuthContext, module: BusinessModule): boolean {
  return module !== "data_import" && module !== "account_management" || context.accountType === "ADMIN_ACCOUNT";
}

export function canEditRegion(context: AuthContext, region: string | null): boolean {
  return context.accountType === "ADMIN_ACCOUNT" || (context.regionScope.kind === "SELECTED" && region !== null && context.regionScope.regions.includes(region));
}

export function canDeleteRecord(context: AuthContext, region: string | null, createdByAccountId: string | null, dataSource?: string): boolean {
  if (createdByAccountId === ADMIN_ACCOUNT_ID) return false;
  if (dataSource !== undefined && dataSource !== "region_account_manual" && dataSource !== "employee_manual") return false;
  return context.accountType === "ADMIN_ACCOUNT" || (canEditRegion(context, region) && createdByAccountId === context.accountId);
}

export function regionFilter(scope: RegionScope, column: string, startAt = 2): { sql: string; params: string[][] } {
  if (scope.kind === "ALL") return { sql: "TRUE", params: [] };
  if (scope.regions.length === 0) return { sql: "FALSE", params: [] };
  return { sql: `${column} = ANY($${startAt}::text[])`, params: [[...scope.regions]] };
}
