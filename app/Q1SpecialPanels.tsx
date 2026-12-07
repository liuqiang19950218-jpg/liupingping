"use client";

import { Fragment, useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import "./dashboard-customer-lists.css";
import { canDrillCustomerList } from "../lib/dashboard-customer-lists";
import { collectionScopeSummary, detailScopeLabel } from "../lib/detail-scope-summary";
import { useDashboardData } from "./dashboard-postgres-data";
import { pgSheet, pgSpdSheet, numberOf, normalize, cell, materialCell, isReconciled, isStandardMaterialEligible, isSpdCollected, isCollected, hasReconciliationDifference, spdCollectionRows, spdFieldAliases, formatPercent, type MaterialKind, type MaterialDefinition, type CollectionRow, type ReplyRateRow, type CollectionDrillRow, type CollectionDrilldown, type CollectionDrillSelection, type SavedSheet } from "../lib/dashboard-special-data";
import "./q1-special-panels.css";
import "./q1-special-panels-layout-overrides.css";
import "./q1-special-drilldown.css";
import "./q1-special-drilldown-tech.css";
import "./q1-material-mobile-layout.css";

const PHONE_LAYOUT_QUERY = "(max-width: 760px)";
function subscribePhoneLayout(onStoreChange: () => void) {
  const query = window.matchMedia(PHONE_LAYOUT_QUERY);
  query.addEventListener("change", onStoreChange);
  return () => query.removeEventListener("change", onStoreChange);
}
function getPhoneLayoutSnapshot() { return window.matchMedia(PHONE_LAYOUT_QUERY).matches; }
function getServerPhoneLayoutSnapshot() { return false; }
function usePhoneLayout() {
  return useSyncExternalStore(subscribePhoneLayout, getPhoneLayoutSnapshot, getServerPhoneLayoutSnapshot);
}

const S = {
  specialInfo: "\u4e13\u9879\u7ba1\u7406\u4fe1\u606f",
  pageTitle: "\u8d44\u6599\u6536\u96c6\u4e0e\u672a\u5bf9\u8d26\u5ba2\u6237",
  collection: "\u8d44\u6599\u6536\u96c6",
  unaccounted: "\u672a\u5bf9\u8d26\u5ba2\u6237",
  overview: "\u8d44\u6599\u6536\u96c6\u603b\u89c8",
  effectiveReply: "\u6709\u6548\u56de\u51fd\u7387\uff08\u6309\u533a\u57df\uff09",
  materialType: "\u8d44\u6599\u7c7b\u578b",
  collected: "\u5df2\u6536\u96c6 / \u5e94\u6536\u96c6",
  rate: "\u6536\u96c6\u7387",
  followRegions: "\u9700\u8ddf\u8fdb\u533a\u57df\u4e0e\u6536\u96c6\u7387",
  noData: "\u6682\u65e0\u8d44\u6599\u6536\u96c6\u6570\u636e",
  allComplete: "\u6240\u6709\u533a\u57df100%",
  lossEmpty: "\u5f53\u524d\u5b63\u5ea6\u6682\u65e0\u4e22\u7968\u5dee\u989d\u660e\u7ec6\u3002",
  unaccountedEmpty: "\u5f53\u524d\u5b63\u5ea6\u6682\u65e0\u672a\u5bf9\u8d26\u5ba2\u6237\u3002",
  region: "\u533a\u57df",
  customer: "\u5ba2\u6237",
  note: "\u672a\u5bf9\u8d26\u539f\u56e0",
};

const displayValue = (value: string) => value.trim() || "—";
const reconciliationStatus = (row: unknown[], headers: string[]) =>
  cell(row, headers, "\u662f\u5426\u5bf9\u6e05") || (isReconciled(row, headers) ? "\u5df2\u5bf9\u6e05" : "\u672a\u5bf9\u8d26");

function toCollectionDrillRow(
  row: unknown[],
  headers: string[],
  materialStatus: string,
  index: number,
): CollectionDrillRow {
  return {
    id: [cell(row, headers, "\u8d26\u5957"), cell(row, headers, "\u533a\u57df"), cell(row, headers, "\u5ba2\u6237\u540d\u79f0"), index].join("|"),
    accountSet: displayValue(cell(row, headers, "\u8d26\u5957")),
    region: displayValue(cell(row, headers, "\u533a\u57df")),
    customer: displayValue(cell(row, headers, "\u5ba2\u6237\u540d\u79f0")),
    materialStatus,
    displayMaterialStatus: materialStatus,
    reconciliationStatus: displayValue(reconciliationStatus(row, headers)),
    companyReceivable: displayValue(cell(row, headers, "\u516c\u53f8\u5e94\u6536")),
    customerBookAmount: displayValue(cell(row, headers, "\u5ba2\u6237\u8d26\u9762\u91d1\u989d")),
    differenceAmount: displayValue(cell(row, headers, "\u5bf9\u8d26\u5dee\u989d")),
  };
}

function buildCollectionDrilldown(
  selection: CollectionDrillSelection,
  sheet?: SavedSheet,
  spdSheet?: SavedSheet,
): CollectionDrilldown {
  if (selection.type === "reply") {
    const headers = sheet?.headers ?? [];
    const rows = (sheet?.rows ?? [])
      .filter((row) => isReconciled(row, headers))
      .filter((row) => (cell(row, headers, "\u533a\u57df") || "\u672a\u586b\u5199") === selection.region)
      .map((row, index) =>
        toCollectionDrillRow(
          row,
          headers,
          normalize(materialCell(row, headers, ["\u5bf9\u8d26\u51fd"])) === "\u5df2\u76d6\u7ae0" ? "\u6709\u6548\u56de\u51fd" : "\u672a\u6709\u6548\u56de\u51fd",
          index,
        ),
      );
    return {
      title: `${selection.region}\u6709\u6548\u56de\u51fd\u660e\u7ec6`,
      description: "\u5f53\u524d\u5bf9\u8d26\u5b63\u5ea6\u3001\u5f53\u524d\u533a\u57df\u7684\u5df2\u5bf9\u8d26\u5ba2\u6237\u3002\u6709\u6548\u56de\u51fd\u4ec5\u8ba4\u5b9a\u4e3a\u300c\u5df2\u76d6\u7ae0\u300d\u3002",
      rows,
      positiveStatus: "\u6709\u6548\u56de\u51fd",
      negativeStatus: "\u672a\u6709\u6548\u56de\u51fd",
      isSpd: false,
      statusColumnLabel: "\u8d44\u6599\u72b6\u6001",
    };
  }

  const { material } = selection;
  const fromSpd = material.kind === "spd" || material.kind === "stock";
  const sourceSheet = fromSpd ? spdSheet : sheet;
  const headers = sourceSheet?.headers ?? [];
  const source = sourceSheet?.rows ?? [];
  const population = fromSpd
    ? spdCollectionRows(sourceSheet)
    : source.filter((row) => material.kind === "transit"
      ? isReconciled(row, headers) && hasReconciliationDifference(row, headers)
      : isStandardMaterialEligible(row, headers));
  const aliases = fromSpd ? spdFieldAliases(material) : material.aliases;
  const rows = population.map((row, index) => {
    const sourceStatus = materialCell(row, headers, aliases);
    const collected = fromSpd
      ? isSpdCollected(sourceStatus)
      : isCollected(material.name, sourceStatus);
    const drillRow = toCollectionDrillRow(
      row,
      headers,
      collected ? "\u5df2\u6536\u96c6" : "\u672a\u6536\u96c6",
      index,
    );
    return fromSpd ? { ...drillRow, displayMaterialStatus: displayValue(sourceStatus) } : drillRow;
  });
  return {
    title: `${material.name}\u6536\u96c6\u660e\u7ec6`,
    description: fromSpd
      ? "\u6570\u636e\u6765\u6e90\uff1a\u72ec\u7acb\u5bfc\u5165\u7684SPD\u8868\u3002"
      : "\u6570\u636e\u6765\u6e90\uff1a\u5f53\u524d\u5b63\u5ea6\u5df2\u5bf9\u8d26\u5ba2\u6237\u3002",
    rows,
    positiveStatus: "\u5df2\u6536\u96c6",
    negativeStatus: "\u672a\u6536\u96c6",
    isSpd: fromSpd,
    statusColumnLabel: material.kind === "spd" ? "SPD\u786e\u8ba4\u72b6\u6001" : material.kind === "stock" ? "SPD\u5e93\u5b58\u786e\u8ba4\u72b6\u6001" : "\u8d44\u6599\u72b6\u6001",
  };
}

function InfoTip({ text }: { text: string }) {
  return <span className="collection-info" tabIndex={0} title={text} aria-label={text}>i</span>;
}

function MaterialIcon({ kind }: { kind: MaterialKind }) {
  const glyph: Record<MaterialKind, string> = { confirmation: "✓", letter: "✉", spd: "▤", stock: "◆", delivery: "↗", transit: "▰", writeoff: "◎" };
  return <span className={`collection-material-icon ${kind}`} aria-hidden="true">{glyph[kind]}</span>;
}

function ReplyLevelDot({ rank, rate }: { rank: number; rate: number }) {
  const level = rate >= 80 ? "excellent" : rate >= 60 ? "good" : "warning";
  return <span className={`reply-rank ${level}`}>{rank}</span>;
}

function VerticalScrollList({ children }: { children: ReactNode }) {
  return <div className="special-scroll-shell">
    <div className="special-scroll-list">{children}</div>
  </div>;
}

function CollectionOverviewCard({ rows, onDrilldown, expanded, onToggle, followScope, expandedFollowKey, onToggleFollow }: { rows: CollectionRow[]; onDrilldown: (material: MaterialDefinition) => void; expanded: boolean; onToggle: () => void; followScope: string; expandedFollowKey: string | null; onToggleFollow: (key: string) => void }) {
  return <article className="collection-card overview-card">
    <header className="collection-card-head"><h3>{S.overview} <InfoTip text="展示各类资料的收集完成情况及需重点跟进区域。" /></h3></header>
    <div className="collection-table-wrap"><table className="collection-overview-table"><thead><tr><th>{S.materialType}</th><th>{S.collected}</th><th>{S.rate}</th><th>{S.followRegions}</th><th className="collection-mobile-follow-toggle-head" aria-label="操作" /></tr></thead>
      <tbody>{rows.length ? rows.map((item, index) => {
        const followKey = `${followScope}-${item.kind}-${item.name}`;
        const followOpen = expandedFollowKey === followKey;
        const followDetailId = `collection-follow-detail-${index}`;
        const followText = item.followRegions.length ? item.followRegions.map((region) => `${region.name}${formatPercent(region.rate)}`).join("、") : S.allComplete;
        return <Fragment key={item.name}><tr className={`collection-drill-row ${!expanded && index >= 4 ? "mobile-collapsed-row" : ""}`} tabIndex={0} onClick={() => onDrilldown(item)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onDrilldown(item); } }}>
          <td><div className="collection-material-name"><MaterialIcon kind={item.kind} /><span>{item.name}</span></div></td>
          <td className="collection-numeric">{item.completed} / {item.total}</td>
          <td className={`collection-rate ${item.rate < 90 ? "low" : ""}`}>{formatPercent(item.rate)}</td>
          <td className="collection-follow">{item.followRegions.length ? <span className="collection-follow-list">{item.followRegions.map((region) => <span className="collection-follow-item" key={region.name}><span className="collection-follow-name">{region.name}</span><span className="collection-follow-rate">{formatPercent(region.rate)}</span></span>)}</span> : S.allComplete}</td>
          <td className="collection-mobile-follow-toggle"><button type="button" aria-expanded={followOpen} aria-controls={followDetailId} onClick={(event) => { event.stopPropagation(); onToggleFollow(followKey); }} onKeyDown={(event) => event.stopPropagation()}>{followOpen ? "收起" : "展开"}</button></td>
        </tr>{followOpen ? <tr id={followDetailId} className="collection-follow-detail-row"><td colSpan={5}><div className="collection-follow-detail"><strong>{S.followRegions}</strong><span>{followText}</span></div></td></tr> : null}</Fragment>;
      }) : <tr><td colSpan={5} className="collection-empty">{S.noData}</td></tr>}</tbody>
    </table></div>{rows.length > 4 ? <button type="button" className="mobile-expand-button" aria-expanded={expanded} onClick={onToggle}>{expanded ? `收起全部 ${rows.length} 项⌃` : `展开全部 ${rows.length} 项⌄`}</button> : null}
  </article>;
}

function ReplyRateCard({ rows, onDrilldown }: { rows: ReplyRateRow[]; onDrilldown: (region: string) => void }) {
  return <article className="collection-card reply-card">
    <header className="collection-card-head"><h3>{S.effectiveReply} <InfoTip text="有效回函率 = 已盖章客户数 ÷ 应收集对账函客户数。" /></h3></header>
    <div className="reply-rate-list">{rows.length ? rows.map((item, index) => <button className="reply-rate-row" type="button" key={item.name} title={`${item.name}${formatPercent(item.rate)}`} onClick={() => onDrilldown(item.name)}>
      <ReplyLevelDot rank={index + 1} rate={item.rate} /><strong>{item.name}</strong><span className="reply-count">{item.replied} / {item.total}</span><b>{formatPercent(item.rate)}</b>
    </button>) : <p className="collection-empty">{S.noData}</p>}</div>
    <footer className="reply-legend"><span><i className="excellent" />{"\u4f18\u79c0\uff08\u226580%\uff09"}</span><span><i className="good" />{"\u826f\u597d\uff0860%\uff5e80%\uff09"}</span><span><i className="warning" />{"\u5f85\u63d0\u5347\uff08\u4f4e\u4e8e60%\uff09"}</span></footer>
  </article>;
}

function CollectionDrilldownDialog({ data, globalSummary, detailLabel, onClose }: { data: CollectionDrilldown; globalSummary: { completed: number; total: number; rate: number }; detailLabel: string; onClose: () => void }) {
  const [category, setCategory] = useState<"all" | "positive" | "negative">("all");
  useEffect(() => setCategory("all"), [data.title]);
  const rows = useMemo(() => {
    if (category === "positive") return data.rows.filter((row) => row.materialStatus === data.positiveStatus);
    if (category === "negative") return data.rows.filter((row) => row.materialStatus === data.negativeStatus);
    return data.rows;
  }, [category, data]);
  const ownSummary = collectionScopeSummary(data);
  const categoryCount = (status: string) => data.rows.filter((row) => row.materialStatus === status).length;
  return <div className="collection-drill-mask" role="presentation" onMouseDown={onClose}>
    <section className="collection-drill-dialog detail-table-tool" role="dialog" aria-modal="true" aria-label={data.title} onMouseDown={(event) => event.stopPropagation()}>
      <header className="collection-drill-head">
        <div><p>资料收集与未对账客户</p><h2>{data.title}</h2><span>{data.description}</span></div>
        <button type="button" aria-label="关闭明细" onClick={onClose}>×</button>
      </header>
      <div className="collection-drill-summary" aria-label="全区域统计">全区域统计：已收集 {globalSummary.completed} / 应收集 {globalSummary.total} · 收集率 {formatPercent(globalSummary.rate)}</div>
      <div className="collection-drill-summary" aria-label={detailLabel}>{detailLabel}：已收集 {ownSummary.completed} / 应收集 {ownSummary.total} · 收集率 {formatPercent(ownSummary.rate)}</div>
      <div className="collection-drill-tabs" role="tablist" aria-label="明细分类">
        <button type="button" role="tab" aria-selected={category === "all"} className={category === "all" ? "active" : ""} onClick={() => setCategory("all")}>全部 <b>{data.rows.length}</b></button>
        <button type="button" role="tab" aria-selected={category === "positive"} className={category === "positive" ? "active" : ""} onClick={() => setCategory("positive")}>{data.positiveStatus} <b>{categoryCount(data.positiveStatus)}</b></button>
        <button type="button" role="tab" aria-selected={category === "negative"} className={category === "negative" ? "active" : ""} onClick={() => setCategory("negative")}>{data.negativeStatus} <b>{categoryCount(data.negativeStatus)}</b></button>
      </div>
      <div className="collection-drill-summary">当前分类共 <b>{rows.length}</b> 家客户，仅包含当前账号可查看的明细。</div>
      <div className="collection-drill-table local-table">
        {data.isSpd ? <table className="spd-drilldown-table"><thead><tr><th>序号</th><th>账套</th><th>区域</th><th>客户名称</th><th>{data.statusColumnLabel}</th></tr></thead>
          <tbody>{rows.length ? rows.map((row, index) => <tr key={row.id}>
            <td>{index + 1}</td><td>{row.accountSet}</td><td>{row.region}</td><td className="collection-drill-customer">{row.customer}</td><td><span className={`collection-drill-status ${row.materialStatus.includes("\u672a") ? "pending" : "done"}`}>{row.displayMaterialStatus}</span></td>
          </tr>) : <tr><td colSpan={5} className="table-empty">当前条件下暂无明细数据</td></tr>}</tbody>
        </table> : <table><thead><tr><th>序号</th><th>账套</th><th>区域</th><th>客户名称</th><th>资料状态</th><th>对账状态</th><th>公司应收</th><th>客户账面金额</th><th>对账差额</th></tr></thead>
          <tbody>{rows.length ? rows.map((row, index) => <tr key={row.id} className={Math.abs(numberOf(row.differenceAmount)) > 0.000001 ? "has-difference" : ""}>
            <td>{index + 1}</td><td>{row.accountSet}</td><td>{row.region}</td><td className="collection-drill-customer">{row.customer}</td><td><span className={`collection-drill-status ${row.materialStatus.includes("\u672a") ? "pending" : "done"}`}>{row.materialStatus}</span></td><td>{row.reconciliationStatus}</td><td className="money-cell">{row.companyReceivable}</td><td className="money-cell">{row.customerBookAmount}</td><td className="money-cell difference-cell">{row.differenceAmount}</td>
          </tr>) : <tr><td colSpan={9} className="table-empty">当前条件下暂无明细数据</td></tr>}</tbody>
        </table>}
      </div>
    </section>
  </div>;
}

export function Q1SpecialPanels({ isAdmin, ownRegions }: { isAdmin: boolean; ownRegions: string[] }) {
  const { quarter: selected, rows, differenceItems, materialStatus, spdDashboard, customerLists, customerListsLoading, customerListsError, selectQuarter, display, displayLoading: loading, displayError: error } = useDashboardData();
  const canDrill = useCallback((region: string) => isAdmin || ownRegions.includes(region), [isAdmin, ownRegions]);
  const phoneLayout = usePhoneLayout();
  const [tab, setTab] = useState<"collection" | "unaccounted">("unaccounted");
  const [mobileTab, setMobileTab] = useState<"collection" | "reply" | "unaccounted">("collection");
  const [drillSelection, setDrillSelection] = useState<CollectionDrillSelection | null>(null);
  const [collectionExpandedQuarter, setCollectionExpandedQuarter] = useState<string | null>(null);
  const [unaccountedExpandedQuarter, setUnaccountedExpandedQuarter] = useState<string | null>(null);
  const [expandedFollowKey, setExpandedFollowKey] = useState<string | null>(null);
  const quarter = selected?.label ?? "";
  const collectionExpanded = collectionExpandedQuarter === selected?.code;
  const unaccountedExpanded = unaccountedExpandedQuarter === selected?.code;
  const showCollection = phoneLayout ? mobileTab === "collection" : true;
  // Desktop presents the three existing management blocks together below the
  // full-width action list.  Phone navigation remains deliberately unchanged.
  const showReply = phoneLayout ? mobileTab === "reply" : true;
  const showUnaccounted = phoneLayout ? mobileTab === "unaccounted" : true;
  const sheet = useMemo(() => pgSheet(rows, materialStatus, differenceItems, selected?.code ?? ""), [rows, materialStatus, differenceItems, selected?.code]);
  const spdSheet = useMemo(() => pgSpdSheet(spdDashboard), [spdDashboard]);
  const data = display ? { ...display.special, unaccounted: customerLists?.unaccounted ?? [] } : undefined;
  const openUnaccountedCustomer = (item: { region: string; customer: string }) => {
    if (!selected || !canDrillCustomerList(isAdmin, ownRegions, item.region)) return;
    localStorage.setItem("reconciliation-detail-target", JSON.stringify({ customer: item.customer }));
    selectQuarter(selected.code);
    window.dispatchEvent(new Event("reconciliation-open-current-detail"));
  };
  const globalDrillSummary = drillSelection?.type === "material"
    ? data?.collection.find((item) => item.kind === drillSelection.material.kind)
    : (() => { const reply = data?.replyRates.find((item) => drillSelection?.type === "reply" && item.name === drillSelection.region); return reply ? { completed: reply.replied, total: reply.total, rate: reply.rate } : undefined; })();
  const drilldown = useMemo(
    () => drillSelection ? buildCollectionDrilldown(drillSelection, sheet, spdSheet) : null,
    [drillSelection, sheet, spdSheet],
  );
  if (!quarter) return null;
  if (error) return <section className="q1-special"><p className="collection-empty">无法读取本季度资料看板：{error}</p></section>;
  if (loading || !data) return <section className="q1-special"><p className="collection-empty">正在读取本季度资料看板…</p></section>;
  return <section className={`q1-special desktop-special-${tab} mobile-special-${mobileTab}`}>
    <div className="special-head"><div><p>{quarter} {S.specialInfo}</p><h2>{S.pageTitle}</h2></div><div className="special-tabs desktop-special-tabs" role="tablist" aria-label={S.pageTitle}>
      <button role="tab" aria-selected={tab === "collection"} className={tab === "collection" ? "active" : ""} onClick={() => setTab("collection")}>{S.collection}</button>
      <button role="tab" aria-selected={tab === "unaccounted"} className={tab === "unaccounted" ? "active" : ""} onClick={() => setTab("unaccounted")}>{S.unaccounted}（{data.unaccounted.length}）</button>
    </div><div className="special-tabs mobile-special-tabs" role="tablist" aria-label="专项管理情况手机内容切换">
      <button type="button" role="tab" aria-selected={mobileTab === "collection"} className={mobileTab === "collection" ? "active" : ""} onClick={() => setMobileTab("collection")}>{S.collection}</button>
      <button type="button" role="tab" aria-selected={mobileTab === "reply"} className={mobileTab === "reply" ? "active" : ""} onClick={() => setMobileTab("reply")}>{S.effectiveReply}</button>
      <button type="button" role="tab" aria-selected={mobileTab === "unaccounted"} className={mobileTab === "unaccounted" ? "active" : ""} onClick={() => setMobileTab("unaccounted")}>{S.unaccounted}（{data.unaccounted.length}）</button>
    </div></div>
    <div className="collection-dashboard">{showCollection ? <CollectionOverviewCard rows={data.collection} expanded={collectionExpanded} onToggle={() => setCollectionExpandedQuarter((value) => value === selected?.code ? null : selected?.code ?? null)} followScope={selected?.code ?? ""} expandedFollowKey={expandedFollowKey} onToggleFollow={(key) => setExpandedFollowKey((value) => value === key ? null : key)} onDrilldown={(material) => setDrillSelection({ type: "material", material })} /> : null}
      {showReply ? <ReplyRateCard rows={data.replyRates} onDrilldown={(region) => canDrill(region) && setDrillSelection({ type: "reply", region })} /> : null}
      {showUnaccounted ? <div className={`special-legacy-panel mobile-unaccounted-panel${unaccountedExpanded ? " is-expanded" : ""}`}><VerticalScrollList><table><colgroup><col className="unaccounted-region-column" /><col className="unaccounted-customer-column" /><col className="unaccounted-reason-column" /></colgroup><thead><tr><th>{S.region}</th><th>{S.customer}</th><th>{S.note}</th></tr></thead><tbody>{customerListsError ? <tr><td colSpan={3} role="alert">客户名单读取失败：{customerListsError}</td></tr> : customerListsLoading || !customerLists ? <tr><td colSpan={3}>正在读取未对账客户名单…</td></tr> : data.unaccounted.length ? data.unaccounted.map((item, index) => <tr className={!unaccountedExpanded && index >= 4 ? "mobile-collapsed-row" : ""} key={`${item.region}-${item.customer}`}><td>{item.region}</td><td>{canDrillCustomerList(isAdmin, ownRegions, item.region) ? <button type="button" className="dashboard-customer-link" onClick={() => openUnaccountedCustomer(item)}>{item.customer}</button> : item.customer}</td><td className="unaccounted-reason-cell"><span className="unaccounted-reason-text" title={item.note || undefined}>{item.note || "—"}</span></td></tr>) : <tr><td colSpan={3}>{S.unaccountedEmpty}</td></tr>}</tbody></table></VerticalScrollList>{data.unaccounted.length > 4 ? <button type="button" className="mobile-unaccounted-expand" aria-expanded={unaccountedExpanded} onClick={() => setUnaccountedExpandedQuarter((value) => value === selected?.code ? null : selected?.code ?? null)}>{unaccountedExpanded ? "收起⌃" : `展开全部 ${data.unaccounted.length} 家⌄`}</button> : null}</div> : null}
    </div>
    {drilldown && globalDrillSummary && <CollectionDrilldownDialog globalSummary={globalDrillSummary} detailLabel={detailScopeLabel(isAdmin, ownRegions, "资料")} data={drilldown} onClose={() => setDrillSelection(null)} />}
  </section>;
}
