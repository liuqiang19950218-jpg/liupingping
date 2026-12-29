"use client";

import { useEffect, useState } from "react";
import { SidebarIcon } from "./SidebarIcon";
import { QuarterlyReconciliation } from "./QuarterlyReconciliation";
import { ReconciliationHistoryDashboard } from "./ReconciliationHistoryDashboard";
import { Q1ActionPanel } from "./Q1ActionPanel";
import { Q1SpecialPanels } from "./Q1SpecialPanels";
import { UnresolvedFollowupDashboard } from "./UnresolvedFollowupDashboard";
import { ManagementCockpit } from "./ManagementCockpit";
import { ProblemDashboard } from "./ProblemDashboard";
import { CurrentYearLinkedSummary } from "./CurrentYearLinkedSummary";
import { DashboardDataProvider, useDashboardData } from "./dashboard-postgres-data";
import { AccountLogin, ChangePassword } from "./AccountLogin";
import { AccountManagement } from "./AccountManagement";
import "./app-shell.css";
import "./shell-overrides.css";
import "./problem-dashboard-header.css";
import "./dashboard-cockpit.css";
import "./dashboard-management-layout.css";
import "./desktop-beautify.css";
import "./pc-eight-improvements.css";

const T = { brand:"应收对账管理系统", sub:"AR RECONCILIATION MANAGEMENT", history:"对账看板", current:"本季度对账详细情况", import:"数据导入", tracker:"未解决客户跟进", cockpit:"管理层驾驶舱", issue:"问题解决看板", local:"自动保存：已保存" };
type View = "history" | "current" | "import" | "tracker" | "cockpit" | "problem" | "settings";
type AccountUser = { accountId: string; name: string; accountType: "REGION_ACCOUNT" | "ADMIN_ACCOUNT"; regionScope: { kind: "ALL" } | { kind: "SELECTED"; regions: string[] } };

function GlobalQuarterFilter() {
  const { quarters, quarter, selectQuarter } = useDashboardData();
  if (!quarters.length) return null;
  return <div className="global-quarter-filter"><label>对账季度<select value={quarter?.code ?? ""} aria-label="筛选看板季度" onChange={(event) => selectQuarter(event.target.value)}>{quarters.map((item) => <option value={item.code} key={item.code}>{item.label}</option>)}</select></label><span>切换后自动显示该季度数据</span></div>;
}

export default function Home() {
  const [view, setView] = useState<View>("history");
  const [user, setUser] = useState<AccountUser | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [tab, setTab] = useState<"cockpit" | "issue">("cockpit");
  // All reconciliation workbooks live in browser storage.  Delay their
  // rendering until the browser has mounted so SSR never compares an empty
  // server snapshot with the user's local workbook.
  const [hydrated, setHydrated] = useState(false);
  const title = view === "history" ? T.history : view === "current" ? T.current : view === "import" ? T.import : view === "tracker" ? T.tracker : view === "problem" ? T.issue : T.cockpit;
  const hint = view === "history" ? "查看历史季度对清情况与专项信息" : view === "current" ? "查看、筛选、填写与导出对账明细" : view === "import" ? "上传季度表、替换往来明细与管理本机数据" : view === "tracker" ? "全量台账、持续跟进、动态处理" : view === "problem" ? "看问题、看责任、看进度、促闭环" : "看全局、看风险、看趋势、做决策";
  // Render the clock after hydration so the server and browser never compare
  // two separately generated timestamps.
  const [updatedAt, setUpdatedAt] = useState("");
  useEffect(() => {
    setUpdatedAt(new Intl.DateTimeFormat("zh-CN", { dateStyle:"medium", timeStyle:"short", hour12:false }).format(new Date()));
  }, []);
  const cockpit = (next:"cockpit" | "issue") => { setTab(next); setView("cockpit"); };
  const openTracker = (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(filters).toString();
    window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
    window.dispatchEvent(new CustomEvent("reconciliation-followup-filter", { detail: filters }));
    setView("tracker");
  };
  useEffect(() => {
    const openCurrentDetail = () => setView("current");
    window.addEventListener("reconciliation-open-current-detail", openCurrentDetail);
    window.addEventListener("reconciliation-open-postgres-quarter", openCurrentDetail);
    return () => {
      window.removeEventListener("reconciliation-open-current-detail", openCurrentDetail);
      window.removeEventListener("reconciliation-open-postgres-quarter", openCurrentDetail);
    };
  }, []);

  useEffect(() => {
    setHydrated(true);
  }, []);
  const refreshSession = () => {
    setAuthLoading(true);
    fetch("/api/auth/me", { cache: "no-store" })
      .then((response) => response.ok ? response.json() : { user: null })
      .then((payload) => setUser(payload.user ?? null))
      .catch(() => setUser(null))
      .finally(() => setAuthLoading(false));
  };
  useEffect(() => { refreshSession(); }, []);

  if (!hydrated) {
    return <main className="app-shell app-shell-loading" aria-busy="true"><div>正在加载本机对账数据…</div></main>;
  }
  if (authLoading) {
    return <main className="app-shell app-shell-loading" aria-busy="true"><div>正在加载本机对账数据…</div></main>;
  }
  if (!user) return <AccountLogin onLoggedIn={refreshSession} />;
  if (view === "settings" && user.accountType === "ADMIN_ACCOUNT") return <><AccountManagement onClose={() => setView("history")} />{passwordOpen && <ChangePassword onClose={() => setPasswordOpen(false)} />}</>;
  const logout = async () => { await fetch("/api/auth/me", { method: "DELETE" }); setUser(null); setView("history"); };
  const canImport = user.accountType === "ADMIN_ACCOUNT";
  const readPurpose = view === "history" ? "dashboard" : "operational";

  return <DashboardDataProvider key={user.accountId + ":" + readPurpose} purpose={readPurpose}><main className={`app-shell ${view === "current" ? "reconciliation-page" : ""}`}>
    <aside className="side-nav">
      <div className="side-brand"><span className="sidebar-logo-wrap" aria-hidden="true"><span className="sidebar-logo-glow" /><svg className="sidebar-logo" viewBox="0 0 48 50"><image href="/sidebar-neon/logo.png" width="48" height="50" /></svg></span><div><strong>{T.brand}</strong><span>AR RECONCILIATION<br />MANAGEMENT</span></div></div>
      <nav aria-label="桌面业务导航">
        <button className={view === "history" ? "selected" : ""} onClick={() => setView("history")}><i><SidebarIcon name="dashboard" solid={view === "history"} /></i>{T.history}</button>
        <button className={view === "current" ? "selected" : ""} onClick={() => setView("current")}><i><SidebarIcon name="document" solid={view === "current"} /></i><span className="sidebar-long-label">{T.current}</span></button>
        <button className={view === "tracker" ? "selected" : ""} aria-current={view === "tracker" ? "page" : undefined} onClick={() => openTracker()}><i><SidebarIcon name="customer" solid={view === "tracker"} /></i>{T.tracker}</button>
        <button className={view === "cockpit" && tab === "cockpit" ? "selected" : ""} onClick={() => cockpit("cockpit")}><i><SidebarIcon name="clock" solid={view === "cockpit" && tab === "cockpit"} /></i>{T.cockpit}</button>
        <button className={view === "problem" ? "selected" : ""} aria-current={view === "problem" ? "page" : undefined} onClick={() => setView("problem")}><i><SidebarIcon name="issue" solid={view === "problem"} /></i>{T.issue}</button>
        {canImport && <button className={view === "import" ? "selected" : ""} onClick={() => setView("import")}><i><SidebarIcon name="upload" solid={view === "import"} /></i>{T.import}</button>}
        {user.accountType === "ADMIN_ACCOUNT" && <button onClick={() => setView("settings")}><i><SidebarIcon name="settings" /></i>账号与权限</button>}
      </nav>
      <div className="sidebar-illustration" aria-hidden="true" />
      <div className="side-note"><b>让对账更简单</b><span>让数据更有价值</span></div>
    </aside>
    <section className="work-area">
      <header className="work-header"><div><span className="mobile-work-brand" aria-hidden="true">☰ {T.brand}</span><h1>{title}</h1><p>{hint}</p></div>{view === "problem" ? <div className="problem-header-actions"><small>{`◷ 数据更新时间：${updatedAt}`}</small><button onClick={() => window.dispatchEvent(new Event("problem-dashboard-refresh"))}>↻ 刷新数据</button><button className="primary" onClick={() => openTracker()}>进入未解决客户跟进 ›</button></div> : <div className="header-status"><span className="header-user">◉ {user.name}</span><small>{`数据更新时间：${updatedAt}`}</small><button onClick={() => setPasswordOpen(true)}>修改密码</button><button onClick={() => void logout()}>退出</button></div>}</header>
      <div className="mobile-account-bar" style={{ display: "none" }}>
        <span>{user.name}</span>
        <button type="button" onClick={() => void logout()}>退出登录</button>
      </div>
      <div className="work-content">
        {view !== "current" && view !== "import" && (view === "problem" ? <div className="pc-problem-quarter"><GlobalQuarterFilter /></div> : <GlobalQuarterFilter />)}
        {view === "history" ? <><CurrentYearLinkedSummary/><section className="dashboard-management-layer"><Q1ActionPanel isAdmin={user.accountType === "ADMIN_ACCOUNT"} ownRegions={user.regionScope.kind === "SELECTED" ? user.regionScope.regions : []}/><Q1SpecialPanels isAdmin={user.accountType === "ADMIN_ACCOUNT"} ownRegions={user.regionScope.kind === "SELECTED" ? user.regionScope.regions : []}/></section><ReconciliationHistoryDashboard/></> : view === "current" ? <QuarterlyReconciliation isAdmin={user.accountType === "ADMIN_ACCOUNT"}/> : view === "import" ? <QuarterlyReconciliation mode="import" isAdmin={user.accountType === "ADMIN_ACCOUNT"}/> : view === "tracker" ? <UnresolvedFollowupDashboard isAdmin={user.accountType === "ADMIN_ACCOUNT"}/> : view === "problem" ? <ProblemDashboard onOpenFollowup={openTracker}/> : <ManagementCockpit activeTab={tab} onTabChange={setTab} isAdmin={user.accountType === "ADMIN_ACCOUNT"} ownRegions={user.regionScope.kind === "SELECTED" ? user.regionScope.regions : []}/>}
      </div>
    </section>
    <nav className="mobile-bottom-nav" aria-label="业务导航" style={{ gridTemplateColumns: `repeat(${canImport ? 6 : 5}, minmax(0, 1fr))` }}>
      <button type="button" className={view === "history" ? "selected" : ""} aria-label={T.history} onClick={() => setView("history")}><i>◈</i><span>看板</span></button>
      <button type="button" className={view === "current" ? "selected" : ""} aria-label={T.current} onClick={() => setView("current")}><i>≡</i><span>本季</span></button>
      <button type="button" className={view === "tracker" ? "selected" : ""} aria-label={T.tracker} onClick={() => openTracker()}><i>●</i><span>跟进</span></button>
      <button type="button" className={view === "cockpit" && tab === "cockpit" ? "selected" : ""} aria-label={T.cockpit} onClick={() => cockpit("cockpit")}><i>◴</i><span>驾驶舱</span></button>
      <button type="button" className={view === "problem" ? "selected" : ""} aria-label={T.issue} onClick={() => setView("problem")}><i>!</i><span>问题</span></button>
      {canImport && <button type="button" className={view === "import" ? "selected" : ""} aria-label={T.import} onClick={() => setView("import")}><i>↑</i><span>导入</span></button>}
    </nav>
  </main>{passwordOpen && <ChangePassword onClose={() => setPasswordOpen(false)} />}</DashboardDataProvider>;
}
