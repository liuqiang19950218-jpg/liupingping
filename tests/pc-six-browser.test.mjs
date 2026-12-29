import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Resolve the production TS projection helpers in this Node-only fixture.
registerHooks({ resolve(specifier, context, next) {
  if (specifier.startsWith(".") && context.parentURL?.startsWith("file:")) {
    const target = resolve(dirname(fileURLToPath(context.parentURL)), specifier);
    if (existsSync(`${target}.ts`)) return { url: pathToFileURL(`${target}.ts`).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
const { aggregateCockpit } = await import("../lib/cockpit-global-aggregate.mjs");
const { buildGlobalDisplay, cockpitAging } = await import("../lib/dashboard-display.ts");
const { buildDashboardCustomerLists } = await import("../lib/dashboard-customer-lists.ts");
import { chromium } from "playwright";

const root = new URL("..", import.meta.url);
const quarterCode = "2026-Q2";
const fixtureRows = [
  { id: "leaf-nj", sourceRowKey: "1", quarterCode, sourceSequence: "1", importOrder: 1, region: "南京", accountSet: "华东", customer: "南京测试医院", companyReceivable: "600000", customerBookAmount: "500000", reconciliationDifference: "100000", reconciliationStatus: "未对清", badDebtAmount: null, badDebtReason: null, adjustmentAmount: null, adjustmentReason: null, solution: "等待医院处理", solutionDate: "2026-10-01", manualResolutionStatus: null, financeAttention: "none", ownerId: null, ownerName: "叶孝彤" },
  { id: "leaf-sz", sourceRowKey: "2", quarterCode, sourceSequence: "2", importOrder: 2, region: "苏州", accountSet: "华东", customer: "苏州测试医院", companyReceivable: "500000", customerBookAmount: "440000", reconciliationDifference: "60000", reconciliationStatus: "未对清", badDebtAmount: null, badDebtReason: null, adjustmentAmount: null, adjustmentReason: null, solution: "财务调账", solutionDate: "2026-10-02", manualResolutionStatus: null, financeAttention: "需财务复核", ownerId: null, ownerName: "叶孝彤" },
  { id: "other-nt", sourceRowKey: "3", quarterCode, sourceSequence: "3", importOrder: 3, region: "南通", accountSet: "华东", customer: "南通测试医院", companyReceivable: "480000", customerBookAmount: "400000", reconciliationDifference: "80000", reconciliationStatus: "未对清", badDebtAmount: null, badDebtReason: null, adjustmentAmount: null, adjustmentReason: null, solution: "等待销售申请", solutionDate: "2026-10-03", manualResolutionStatus: null, financeAttention: "none", ownerId: null, ownerName: "其他负责人" },
];
const fixtureFollowups = [
  { id: "f-leaf-nj", reconciliationId: "leaf-nj", quarterCode, followStatus: "pending", processStage: "待销售去医院处理", riskLevel: "high", expectedCompleteAt: "2026-10-01", nextFollowUpAt: null, latestFollowUpAt: "2026-09-20", closedAt: null, createdAt: "2026-09-01", updatedAt: "2026-09-20", events: [{ id: "e1", eventType: "follow_up", content: "等待医院", occurredAt: "2026-09-20" }], latestEvent: { id: "e1", eventType: "follow_up", content: "等待医院", occurredAt: "2026-09-20" } },
  { id: "f-leaf-sz", reconciliationId: "leaf-sz", quarterCode, followStatus: "pending", processStage: "待财务调账", riskLevel: "medium", expectedCompleteAt: "2026-10-02", nextFollowUpAt: null, latestFollowUpAt: "2026-10-01", closedAt: null, createdAt: "2026-10-01", updatedAt: "2026-10-01", events: [{ id: "e2", eventType: "follow_up", content: "财务调账", occurredAt: "2026-10-01" }], latestEvent: { id: "e2", eventType: "follow_up", content: "财务调账", occurredAt: "2026-10-01" } },
  { id: "f-other-nt", reconciliationId: "other-nt", quarterCode, followStatus: "pending", processStage: "待销售走申请", riskLevel: "low", expectedCompleteAt: "2026-10-03", nextFollowUpAt: null, latestFollowUpAt: "2026-10-02", closedAt: null, createdAt: "2026-10-02", updatedAt: "2026-10-02", events: [{ id: "e3", eventType: "follow_up", content: "等待销售申请", occurredAt: "2026-10-02" }], latestEvent: { id: "e3", eventType: "follow_up", content: "等待销售申请", occurredAt: "2026-10-02" } },
];

const responseFor = (url) => {
  const parsed = new URL(url);
  const pathname = parsed.pathname;
  const filters = Object.fromEntries(["region", "accountSet", "owner", "customer", "cleared", "follow"].map((name) => [name, parsed.searchParams.get(name) ?? (name === "customer" ? "" : "全部")]));
  const summary = () => aggregateCockpit({ reconciliations: fixtureRows, differences: [], followups: fixtureFollowups, materials: [], regionNames: [], filters });
  if (pathname === "/api/auth/me") return { user: { accountId: "ADMIN", name: "合成测试管理员", accountType: "ADMIN_ACCOUNT", regionScope: { kind: "ALL" } } };
  if (pathname.endsWith("/dashboard-display")) return { quarter: quarterCode, ...buildGlobalDisplay(fixtureRows, [], [], null, quarterCode, fixtureFollowups) };
  if (pathname.endsWith("/dashboard-customer-lists")) return { quarter: quarterCode, ...buildDashboardCustomerLists(fixtureRows, [], [], quarterCode) };
  if (pathname.endsWith("/dashboard-summary")) return { quarter: quarterCode, regions: summary().regions };
  if (pathname.endsWith("/cockpit-summary")) return { quarter: quarterCode, ...summary(), aging: cockpitAging(fixtureRows.filter((row) => (filters.region === "全部" || row.region === filters.region) && (filters.owner === "全部" || row.ownerName === filters.owner)), [], quarterCode) };
  if (pathname === "/api/quarters") return { quarters: [{ code: quarterCode, year: 2026, quarter: 2, cutoffDate: "2026-06-30", status: "OPEN", reconciliationCount: fixtureRows.length }] };
  if (pathname.endsWith("/reconciliations")) return { quarter: quarterCode, reconciliations: fixtureRows };
  if (pathname.endsWith("/difference-items")) return { quarter: quarterCode, count: 0, items: [] };
  if (pathname.endsWith("/followups") || pathname.endsWith("/dashboard-followups")) return { quarter: quarterCode, count: fixtureFollowups.length, eventCount: 3, items: fixtureFollowups };
  if (pathname.endsWith("/material-status")) return { material: [] };
  if (pathname === "/api/historical-settlement-snapshots") return { periods: [] };
  if (pathname.endsWith("/spd-dashboard")) return { quarter: quarterCode, count: 0, summary: { spdConfirmation: { total: 0, submitted: 0, unsubmitted: 0, submissionRate: null }, spdInventoryConfirmation: { total: 0, submitted: 0, unsubmitted: 0, submissionRate: null } }, items: [] };
  throw new Error(`Unexpected browser API request: ${pathname}`);
};
const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const freePort = async () => new Promise((resolve, reject) => {
  const server = createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close((error) => error ? reject(error) : resolve(port));
  });
});

const startTestServer = async (port, stateDirectory, serverRoot = root) => {
  // The application is deployed as a Cloudflare Worker.  Use the existing
  // Wrangler production-artifact path rather than Vite dev mode, whose RSC
  // module URLs are intentionally different from the shipped application.
  // `stateDirectory` is a per-test temporary Miniflare location; browser API
  // calls are intercepted below, so no real business database is contacted.
  const child = spawn(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "dev", "--config", "dist/server/wrangler.json", "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", String(await freePort()), "--persist-to", stateDirectory], { cwd: serverRoot, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; }); child.stderr.on("data", (chunk) => { output += chunk; });
  let spawnError;
  child.once("error", (error) => { spawnError = error; });
  const deadline = Date.now() + 90_000;
  let lastProbe = "Wrangler has not reported Ready on";
  while (Date.now() < deadline) {
    if (spawnError || child.exitCode !== null || child.signalCode !== null) {
      await stopServer(child);
      throw new Error(`Isolated Worker exited before readiness: ${spawnError ?? child.exitCode}\n${output}`);
    }
    try {
      // A successful HTTP response alone can precede Wrangler's final startup.
      if (/Ready on /.test(output)) {
        const response = await fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(5_000) });
        const html = await response.text();
        lastProbe = `HTTP ${response.status}, HTML bytes ${html.length}`;
        if (response.ok && /<html[\s>]/i.test(html) && /<script[\s>]/i.test(html)) return child;
      }
    } catch (error) { lastProbe = error.message; }
    await delay(250);
  }
  await stopServer(child);
  throw new Error(`Timed out starting isolated browser fixture server (${lastProbe}): ${output}`);
};
const browserOptions = (platform = process.platform) => ({
  headless: true,
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  ...(platform === "linux" ? { args: ["--no-sandbox", "--disable-setuid-sandbox"] } : {}),
});
const startBrowser = async () => {
  try { return await chromium.launch(browserOptions()); }
  catch (error) {
    throw new Error(`Chromium could not start. Set CHROME_PATH to an executable, set PLAYWRIGHT_BROWSERS_PATH to an installed Playwright browser directory, or run 'npx playwright install chromium'. ${error instanceof Error ? error.message : String(error)}`);
  }
};
const createFixturePage = async (browser, contextOptions) => {
  const context = await browser.newContext(contextOptions); const browserErrors = []; let fixtureError;
  await context.route("**/api/**", async (route) => {
    try { await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(responseFor(route.request().url())) }); }
    catch (error) { fixtureError = error; await route.abort(); }
  });
  const page = await context.newPage();
  page.on("console", (message) => { if (message.type() === "error") browserErrors.push(message.text()); });
  page.on("pageerror", (error) => browserErrors.push(error.message));
  return { context, page, browserErrors, fixtureError: () => fixtureError };
};
// All writes below are intercepted synthetic HTTP fixtures, never a real database.
const categories = ["transit", "returned_invoice", "lost_invoice", "equipment", "other_with_invoice", "other_without_invoice"];
const stopServer = async (server) => {
  if (!server?.pid || server.exitCode !== null || server.signalCode !== null) return;
  if (process.platform === "win32") {
    const killer = spawn("taskkill", ["/PID", String(server.pid), "/T", "/F"], { stdio: "ignore" });
    await once(killer, "exit");
  } else { server.kill(); await once(server, "exit"); }
};
const cleanupState = async (state) => {
  const target = path.resolve(state);
  assert.ok(target.startsWith(path.resolve(os.tmpdir()) + path.sep) && path.basename(target).startsWith("pc-six-"), "only remove this test's temporary directory");
  await rm(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 }).catch(() => {});
};
const evidence = path.resolve(process.env.PC_EVIDENCE_DIR || path.join(os.tmpdir(), "v3-pc-six-evidence"));
const seedItems = () => categories.map((category, index) => ({ id: `diff-${index}`, category, reconciliationId: "leaf-nj", invoiceNo: index < 5 ? `INV-${index}` : null, invoiceDate: index < 5 ? "2026-06-01" : null, differenceAmount: `${100 + index}`, differenceDescription: `原始说明${index}`, verificationStatus: index < 5 ? "pending" : "not_applicable", attachmentKeys: [] }));
const fixture = async (browser, viewport, mobile = false, region = false) => {
  const f = await createFixturePage(browser, { viewport, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile, reducedMotion: "reduce" });
  await f.context.unroute("**/api/**");
  const items = seedItems(); const writes = []; const faults = []; let nextId = 10; let failNext = false;
  await f.context.route("**/api/**", async (route) => {
    const req = route.request(); const url = new URL(req.url()); const pathname = url.pathname;
    try {
      let body;
      if (pathname.endsWith("/ledger/verify")) body = { status: "matched" };
      else if (pathname.endsWith("/ledger/resolve")) body = { results: [] };
      else if (req.method() !== "GET") {
        const input = req.postData() ? req.postDataJSON() : null; writes.push({ method: req.method(), pathname, input });
        if (failNext) { failNext = false; await route.fulfill({ status: 422, contentType: "application/json", body: JSON.stringify({ error: { code: "VALIDATION_ERROR", message: "合成校验失败" } }) }); return; }
        assert.match(pathname, /\/reconciliations\/leaf-nj\/difference-items(?:\/[^/]+)?$/);
        if (req.method() === "PATCH") { const row = items.find((item) => item.id === pathname.split("/").at(-1)); assert.ok(row); Object.assign(row, input); body = { item: row }; }
        else if (req.method() === "DELETE") { items.splice(items.findIndex((item) => item.id === pathname.split("/").at(-1)), 1); body = { ok: true }; }
        else { const row = { ...input, id: `new-${nextId++}`, reconciliationId: "leaf-nj", verificationStatus: "pending" }; items.push(row); body = { item: row }; }
      } else if (pathname.endsWith("/difference-items")) body = { items, count: items.length, quarter: quarterCode };
      else if (pathname === "/api/auth/me" && region) body = { user: { accountId: "REGION", name: "合成区域用户", accountType: "REGION_ACCOUNT", regionScope: { kind: "SELECTED", regions: ["南京"] } } };
      else body = responseFor(req.url());
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    } catch (error) { faults.push(error.message); await route.abort(); }
  });
  await f.page.clock.install({ time: new Date("2026-12-21T08:00:00Z") });
  // Let normal page timers run while fixing Date for cross-build screenshots.
  await f.page.clock.resume();
  return { ...f, items, writes, faults, fail: () => { failNext = true; } };
};
const nav = async (page, title, mobile = false) => {
  await page.locator(mobile ? ".mobile-bottom-nav" : ".side-nav nav").getByRole("button", { name: new RegExp(title) }).first().click();
  await page.waitForTimeout(1500);
};
const loaded = async (page, port) => {
  const errors = [];
  const onError = (error) => errors.push(error.message);
  const onFailure = (request) => errors.push(`${request.url()}: ${request.failure()?.errorText}`);
  page.on("pageerror", onError);
  page.on("requestfailed", onFailure);
  try {
    const response = await page.goto(`http://127.0.0.1:${port}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    assert.ok(response?.ok(), `Fixture navigation returned HTTP ${response?.status()}`);
    await page.waitForSelector(".current-year-linked-summary:not([aria-busy])", { timeout: 60_000 });
    const summary = page.locator(".current-year-linked-summary");
    assert.equal(await summary.getAttribute("role"), null, await summary.textContent());
    await summary.locator(".summary-metric").first().waitFor({ timeout: 60_000 });
  } catch (error) {
    throw new Error(`Fixture page failed to become ready at ${page.url()}: ${error.message}\nBrowser failures: ${errors.join("\n")}\n${(await page.locator("body").innerText({ timeout: 2_000 }).catch(() => "No body" )).slice(0, 2000)}`, { cause: error });
  } finally {
    page.off("pageerror", onError);
    page.off("requestfailed", onFailure);
  }
  await page.waitForTimeout(1500);
};
const openForm = async (page, mobile = false) => {
  await nav(page, "本季度", mobile);
  await page.locator(mobile ? '.mobile-reconciliation-card button' : '.local-table .fill-button').first().click();
  await page.waitForSelector(".difference-summary-row");
};
const openType = async (page, index) => {
  const close = page.getByRole("button", { name: "关闭差额明细", exact: true });
  if (await close.isVisible()) await close.click();
  await page.locator(".difference-summary-row").nth(index).locator("button").click();
  await page.waitForSelector(".difference-detail-drawer");
};
const capture = async (page, name) => {
  await page.screenshot({ path: path.join(evidence, `${name}.png`), animations: "disabled" });
};

test("PC visual refinements and category saves preserve other five persisted records and drafts", { timeout: 300_000 }, async (t) => {
  await mkdir(evidence, { recursive: true });
  const port = await freePort(); const state = await mkdtemp(path.join(os.tmpdir(), "pc-six-"));
  let server; let browser;
  try {
    server = await startTestServer(port, state); browser = await startBrowser();
    const f = await fixture(browser, { width: 1440, height: 900 }); const { page } = f;
    await loaded(page, port);
    const results = [];
    for (const width of [1440, 1280, 1100]) {
      await page.setViewportSize({ width, height: 900 });
      const quarterLayouts = [];
      for (const title of ["未解决客户跟进", "对账看板", "管理层驾驶舱", "问题解决看板"]) {
        await nav(page, title);
        const q = await page.locator(".global-quarter-filter").evaluate((el) => { const s = getComputedStyle(el), r = el.getBoundingClientRect(); return { width: r.width, height: r.height, padding: s.padding, border: s.border, justifyContent: s.justifyContent }; });
        quarterLayouts.push(q);
        const table = page.locator(title === "对账看板" ? '.collection-overview-table, .mobile-unaccounted-panel table' : title === "问题解决看板" ? '.pd-owner-card table' : '.nonexistent');
        for (let i = 0; i < await table.count(); i++) {
          const actual = await table.nth(i).evaluate((el) => ({ head: [...el.querySelectorAll('thead th')].filter(x => getComputedStyle(x).display !== 'none').map(x => { const s = getComputedStyle(x); return [s.backgroundColor, s.color, s.fontSize, s.fontWeight, s.borderRightColor]; }), rows: [...el.querySelectorAll('tbody td')].map(x => getComputedStyle(x).backgroundColor) }));
          assert.ok(actual.head.length);
          for (const h of actual.head) assert.deepEqual(h, ['rgb(234, 242, 249)', 'rgb(23, 59, 92)', '12px', '700', 'rgb(214, 228, 241)']);
          for (const color of actual.rows) assert.equal(color, 'rgb(255, 255, 255)');
        }
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width} ${title} document overflow`);
        await capture(page, `pc-${width}-${title}`);
      }
      for (const q of quarterLayouts.slice(1)) assert.deepEqual(q, quarterLayouts[0], `${width}px quarter layout matches followup`);
      await nav(page, "本季度");
      await page.waitForSelector('.column-filter-icon[aria-label^="筛选"]');
      const icon = await page.locator('.column-filter-icon[aria-label^="筛选"]').first().evaluate(el => ({ w: el.offsetWidth, h: el.offsetHeight, content: getComputedStyle(el, '::after').content }));
      assert.deepEqual(icon, { w: 17, h: 17, content: '"⌕"' });
      await page.locator('.column-filter-icon[aria-label^="筛选"]').first().click();
      const colors = await page.locator('.column-filter').evaluate(el => [...el.querySelectorAll('b,button')].map(x => getComputedStyle(x).color));
      assert.equal(new Set(colors).size, 1);
      await capture(page, `pc-${width}-detail-filter`);
      await page.locator('.column-filter button').last().click();
      results.push({ width, quarterLayouts, icon, filterColors: colors });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await openForm(page);
    // Dirty every category and a reconciliation field before saving any one type.
    await page.locator('.customer-save-row input').first().fill('432100');
    for (let i = 0; i < 6; i++) {
      await openType(page, i);
      await page.locator('.difference-detail-drawer textarea').first().fill(`未保存草稿${i}`);
      await capture(page, `pc-difference-${i}`);
    }
    for (let i = 0; i < 6; i++) {
      await openType(page, i);
      assert.equal(await page.locator('.difference-detail-drawer textarea').first().inputValue(), `未保存草稿${i}`);
      const before = structuredClone(f.items); const start = f.writes.length;
      await page.locator('.pc-difference-save').click();
      await page.waitForFunction(() => !document.querySelector('.pc-difference-save').disabled);
      assert.equal(f.items.find(row => row.category === categories[i]).differenceDescription, `未保存草稿${i}`);
      assert.deepEqual(f.items.filter(row => row.category !== categories[i]), before.filter(row => row.category !== categories[i]));
      assert.equal(f.writes.length, start + 1); assert.match(f.writes[start].pathname, new RegExp(`/diff-${i}$`));
      assert.equal(await page.locator('.customer-save-row input').first().inputValue(), '432100');
    }
    // Newly created ids are hydrated; another save must patch instead of duplicating.
    await openType(page, 0);
    await page.locator('.drawer-tools button').first().click();
    await page.locator('input[placeholder="填写发票号码"]').last().fill('NEW-INVOICE');
    await page.locator('.difference-detail-drawer textarea').last().fill('新明细');
    await page.locator('.pc-difference-save').click();
    await page.waitForFunction(() => !document.querySelector('.pc-difference-save').disabled);
    assert.equal(f.items.filter(row => row.invoiceNo === 'NEW-INVOICE').length, 1);
    await page.locator('.difference-detail-drawer textarea').last().fill('新明细再次修改');
    await page.locator('.pc-difference-save').click();
    await page.waitForFunction(() => !document.querySelector('.pc-difference-save').disabled);
    assert.equal(f.items.filter(row => row.invoiceNo === 'NEW-INVOICE').length, 1);
    assert.equal(f.items.find(row => row.invoiceNo === 'NEW-INVOICE').differenceDescription, '新明细再次修改');
    const beforeDelete = structuredClone(f.items.filter(row => row.category !== categories[0]));
    await page.locator('.drawer-row-actions').last().getByRole('button', { name: '删除', exact: true }).click();
    await page.locator('.pc-difference-save').click();
    await page.waitForFunction(() => !document.querySelector('.pc-difference-save').disabled);
    assert.deepEqual(f.items.filter(row => row.category !== categories[0]), beforeDelete);
    assert.equal(f.items.filter(row => row.invoiceNo === 'NEW-INVOICE').length, 0);
    // A rejected write retains the unsaved form and can be retried.
    f.fail(); await page.locator('.difference-detail-drawer textarea').first().fill('失败后保留草稿');
    await page.locator('.pc-difference-save').click();
    await page.waitForSelector('.global-save-error-notification');
    assert.equal(await page.locator('.difference-detail-drawer textarea').first().inputValue(), '失败后保留草稿');
    await page.getByRole('button', { name: '关闭保存失败提示' }).click();
    await page.locator('.pc-difference-save').click();
    await page.waitForFunction(() => !document.querySelector('.pc-difference-save').disabled);
    assert.equal(f.items.find(row => row.id === 'diff-0').differenceDescription, '失败后保留草稿');
    await page.getByRole('button', { name: '关闭差额明细', exact: true }).click();
    await page.locator('.customer-save-row input').first().fill('500000');
    const totalStart = f.writes.length;
    for (let i = 0; i < 6; i++) {
      await openType(page, i);
      await page.locator('.difference-detail-drawer textarea').first().fill(`总保存${i}`);
    }
    await page.getByRole('button', { name: '关闭差额明细', exact: true }).click();
    await page.locator('.top-save-button').click();
    await page.waitForSelector('.sales-modal', { state: 'detached' });
    assert.equal(f.writes.length, totalStart + 6);
    for (let i = 0; i < 6; i++) assert.equal(f.items.find(row => row.category === categories[i]).differenceDescription, `总保存${i}`);
    assert.deepEqual(f.faults, []); assert.deepEqual(f.browserErrors.filter(message => !message.includes("422")), []);
    await writeFile(path.join(evidence, 'pc-results.json'), JSON.stringify({ results, writes: f.writes }, null, 2));
    t.diagnostic('1440/1280/1100 visual assertions; six independent saves, create/re-save/delete, rejection/retry, other drafts and reconciliation fields preserved');
    await f.context.close();
  } finally { await browser?.close(); await stopServer(server); await cleanupState(state); }
});

test("phone screenshots match pre-change main at 390/375/320", { timeout: 600_000, skip: !process.env.PC_BASELINE_ROOT }, async (t) => {
  await mkdir(evidence, { recursive: true });
  const candidatePort = await freePort(), baselinePort = await freePort();
  const state = await mkdtemp(path.join(os.tmpdir(), 'pc-six-mobile-'));
  let candidate, baseline, browser;
  try {
    candidate = await startTestServer(candidatePort, path.join(state, 'candidate'));
    baseline = await startTestServer(baselinePort, path.join(state, 'baseline'), process.env.PC_BASELINE_ROOT);
    browser = await startBrowser(); const results = [];
    for (const region of [false, true]) for (const width of [390, 375, 320]) {
      const a = await fixture(browser, { width, height: 844 }, true, region), b = await fixture(browser, { width, height: 844 }, true, region);
      await loaded(a.page, candidatePort); await loaded(b.page, baselinePort);
      const compare = async (name) => {
        await Promise.all([a.page.waitForTimeout(700), b.page.waitForTimeout(700)]);
        const visibleLayout = (p) => p.evaluate(() => [...document.querySelectorAll('body *')].filter(el => {
          const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
        }).map(el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return { tag: el.tagName, text: el.children.length ? null : el.textContent, value: el.value, rect: [r.x, r.y, r.width, r.height], style: [s.display, s.color, s.backgroundColor, s.borderColor, s.borderRadius, s.font, s.padding, s.margin, s.boxShadow] }; }));
        assert.deepEqual(await visibleLayout(a.page), await visibleLayout(b.page), `${width} ${name} visible DOM geometry and styles`);
        // Fix the clock immediately before capture to suppress time-only changes.
        for (const p of [a.page, b.page]) await p.clock.setFixedTime(new Date('2026-12-21T08:00:00Z'));
        const shotA = await a.page.screenshot({ animations: 'disabled' }), shotB = await b.page.screenshot({ animations: 'disabled' });
        const prefix = `phone-${region ? 'region' : 'admin'}-${width}-${name}`;
        await writeFile(path.join(evidence, `${prefix}-after.png`), shotA); await writeFile(path.join(evidence, `${prefix}-before.png`), shotB);
        const pixels = await a.page.evaluate(async ({ left, right }) => {
          const decode = async (data) => { const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob()); const canvas = new OffscreenCanvas(bitmap.width, bitmap.height); const ctx = canvas.getContext('2d'); ctx.drawImage(bitmap, 0, 0); return ctx.getImageData(0, 0, bitmap.width, bitmap.height).data; };
          const [l, r] = await Promise.all([decode(left), decode(right)]); let max = 0, changed = 0;
          for (let i = 0; i < l.length; i += 4) { let delta = 0; for (let c = 0; c < 4; c++) delta = Math.max(delta, Math.abs(l[i+c]-r[i+c])); max = Math.max(max, delta); if (delta) changed++; }
          return { maxChannelDifference: max, changedPixels: changed };
        }, { left: shotA.toString('base64'), right: shotB.toString('base64') });
        assert.ok(pixels.maxChannelDifference <= 1, `${prefix} differs from pre-change main: ${JSON.stringify(pixels)}`);
        results.push({ prefix, binaryIdentical: shotA.equals(shotB), ...pixels, layoutAndStylesIdentical: true });
      };
      for (const title of ['对账看板', '管理层驾驶舱', '问题解决看板', '未解决客户跟进', '本季度']) {
        await nav(a.page, title, true); await nav(b.page, title, true); await compare(title);
      }
      await openForm(a.page, true); await openForm(b.page, true); await compare('填写');
      for (let i = 0; i < 6; i++) {
        await openType(a.page, i); await openType(b.page, i);
        assert.equal(await a.page.locator('.pc-difference-save').isVisible(), false);
        await compare(`差额-${i}`);
      }
      assert.deepEqual(a.faults, []); assert.deepEqual(b.faults, []); assert.deepEqual(a.browserErrors, []); assert.deepEqual(b.browserErrors, []);
      await a.context.close(); await b.context.close();
    }
    await writeFile(path.join(evidence, 'phone-results.json'), JSON.stringify(results, null, 2));
    t.diagnostic(`${results.length} phone comparisons (identical layout/styles, pixel-channel tolerance 1/255) across administrator/region accounts and 390/375/320 phone viewports`);
  } finally { await browser?.close(); await stopServer(candidate); await stopServer(baseline); await cleanupState(state); }
});

test("legacy matched invoice display and saves remain compatible on PC and phones", {timeout:360_000}, async()=>{
  await mkdir(evidence,{recursive:true});
  const port=await freePort(), state=await mkdtemp(path.join(os.tmpdir(),"pc-six-legacy-"));
  let server,browser;
  try{
    server=await startTestServer(port,state);browser=await startBrowser();
    for(const width of [1440,390,320]){
      const mobile=width<=760;
      const f=await fixture(browser,{width,height:900},mobile);
      const old=f.items[0];
      f.items.splice(0,1,...Array.from({length:20},(_,i)=>({...old,id:"legacy-"+i,verificationStatus:"matched",differenceDescription:"legacy-note-"+i})));
      let probes=0;
      await f.context.route("**/ledger/verify",async route=>{probes++;await route.fulfill({json:{status:"not_found",matched:false}})});
      await loaded(f.page,port);await openForm(f.page,mobile);await openType(f.page,0);
      await f.page.waitForTimeout(650);
      assert.equal(await f.page.getByText("往来明细核验：正确",{exact:true}).count(),20);
      assert.equal(probes,0);
      const amount=f.page.locator('.difference-detail-drawer input[type="number"]').first();
      await amount.fill("101");
      await f.page.getByText("往来明细未找到此发票",{exact:true}).waitFor();
      assert.ok(probes>0);
      await amount.fill("100");
      await f.page.waitForFunction(()=>[...document.querySelectorAll(".drawer-verification.correct")].length===20);
      await f.page.locator('.difference-detail-drawer textarea').first().fill("compatible note");
      if(process.env.HISTORICAL_COMPAT_EVIDENCE_DIR)await f.page.screenshot({path:path.join(process.env.HISTORICAL_COMPAT_EVIDENCE_DIR,`legacy-${width}.png`)});
      if(mobile){
        await f.page.getByRole("button",{name:"关闭差额明细",exact:true}).click();
        await f.page.locator(".top-save-button").click();
        await f.page.waitForSelector(".sales-modal",{state:"detached"});
      }else{
        await f.page.locator(".pc-difference-save").click();
        await f.page.waitForFunction(()=>!document.querySelector(".pc-difference-save").disabled);
      }
      assert.equal(f.writes.length,1);
      assert.deepEqual(f.writes[0].input,{differenceDescription:"compatible note"});
      assert.ok(f.items.filter(row=>row.id.startsWith("legacy-")).every(row=>row.verificationStatus==="matched"));
      assert.deepEqual(f.faults,[]);
      await f.context.close();
    }
  }finally{await browser?.close();await stopServer(server);await cleanupState(state);}
});
