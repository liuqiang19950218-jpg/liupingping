import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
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

const startTestServer = async (port, stateDirectory) => {
  // The application is deployed as a Cloudflare Worker.  Use the existing
  // Wrangler production-artifact path rather than Vite dev mode, whose RSC
  // module URLs are intentionally different from the shipped application.
  // `stateDirectory` is a per-test temporary Miniflare location; browser API
  // calls are intercepted below, so no real business database is contacted.
  const child = spawn(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "dev", "--config", "dist/server/wrangler.json", "--ip", "127.0.0.1", "--port", String(port), "--persist-to", stateDirectory], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; }); child.stderr.on("data", (chunk) => { output += chunk; });
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`http://localhost:${port}`, { signal: AbortSignal.timeout(1_000) })).ok) return child;
    } catch { /* The production worker is starting. */ }
    if (child.exitCode !== null) throw new Error(`Isolated Worker exited early: ${output}`);
    await delay(250);
  }
  child.kill(); throw new Error(`Timed out starting isolated browser fixture server: ${output}`);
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
const waitFor = async (page, expression, message) => {
  try { await page.waitForFunction(expression, undefined, { timeout: 20_000 }); }
  catch { throw new Error(`Timed out waiting for ${message}: ${(await page.locator("body").innerText()).slice(0, 1000)}`); }
};
const selectValue = (page, selector, value) => page.locator(selector).first().selectOption(value);
const click = async (page, selector, text = "") => {
  const locator = text ? page.locator(selector).filter({ hasText: text }).first() : page.locator(selector).first();
  await locator.scrollIntoViewIfNeeded(); await locator.click();
};
const metrics = (page, selector) => page.locator(selector).evaluateAll((cards) => Object.fromEntries(cards.map((card) => [card.querySelector("span:not(.metric-icon)")?.textContent.trim() || card.querySelector("span")?.textContent.trim(), card.querySelector("strong, b")?.textContent.trim()])));

test("mobile filters are interactive while desktop shows seven and phones show six KPIs", { timeout: 120_000 }, async (t) => {
  assert.deepEqual(browserOptions("linux").args, ["--no-sandbox", "--disable-setuid-sandbox"]);
  assert.equal(browserOptions("win32").args, undefined);
  const appPort = await freePort();
  const workerState = await mkdtemp(path.join(os.tmpdir(), "recon-mobile-worker-"));
  let server; let browser;
  try {
    server = await startTestServer(appPort, workerState); browser = await startBrowser();
    const desktop = await createFixturePage(browser, { viewport: { width: 1280, height: 900 } });
    await desktop.page.goto(`http://localhost:${appPort}`);
    await waitFor(desktop.page, "document.querySelector('.side-nav') && !document.querySelector('.app-shell-loading')", "hydrated desktop shell");
    await click(desktop.page, ".side-nav button", "问题解决看板");
    await waitFor(desktop.page, "document.querySelectorAll('.pd-kpi').length === 7", "seven desktop problem KPIs");
    await waitFor(desktop.page, "[...document.querySelectorAll('.pd-kpi')].some((card) => card.textContent.includes('需领导介入'))", "desktop leadership KPI label");
    for (const width of [1280, 1366, 1440]) {
      await desktop.page.setViewportSize({ width, height: 900 });
      const layout = await desktop.page.evaluate(() => { const cards = [...document.querySelectorAll(".pd-kpi")]; const leader = cards.find((item) => item.textContent.includes("需领导介入")); return { visible: cards.filter((item) => getComputedStyle(item).display !== "none").length, leaderDisplay: getComputedStyle(leader).display }; });
      assert.equal(layout.visible, 7, `${width}px desktop shows all seven KPIs`); assert.notEqual(layout.leaderDisplay, "none", `${width}px desktop shows the leadership KPI`);
    }
    assert.ifError(desktop.fixtureError()); assert.deepEqual(desktop.browserErrors, []); t.diagnostic("PC widths 1280/1366/1440: seven visible KPIs verified after authenticated API fixture"); await desktop.context.close();

    const mobile = await createFixturePage(browser, { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const { page } = mobile;
    await page.goto(`http://localhost:${appPort}`);
    await waitFor(page, "document.querySelector('.mobile-bottom-nav') && !document.querySelector('.app-shell-loading')", "hydrated mobile shell");
    assert.equal(await page.evaluate(() => window.innerWidth), 390); assert.ok(await page.evaluate(() => navigator.maxTouchPoints >= 1));
    await click(page, '.mobile-bottom-nav button[aria-label="问题解决看板"]');
    await waitFor(page, "document.querySelectorAll('.pd-kpi').length === 7", "seven problem KPIs");
    await waitFor(page, "[...document.querySelectorAll('.pd-kpi')].find((card) => card.textContent.includes('未关闭问题'))?.querySelector('strong')?.textContent.trim() === '3'", "loaded mobile problem KPI data");
    assert.deepEqual(await metrics(page, ".pd-kpi"), { "未关闭问题": "3", "超期未关闭": "3", "7天未跟进": "3", "待销售处理": "2", "待内部处理": "1", "需财务复核": "1", "需领导介入": "0" });
    for (const width of [320, 375, 390, 430]) {
      await page.setViewportSize({ width, height: 844 });
      const layout = await page.evaluate(() => { const cards = [...document.querySelectorAll(".pd-kpi")]; const leader = cards.find((item) => item.textContent.includes("需领导介入")); const visible = cards.filter((item) => getComputedStyle(item).display !== "none"); return { leaderDisplay: getComputedStyle(leader).display, visible: visible.length, cardsInsideViewport: visible.every((item) => { const rect = item.getBoundingClientRect(); return rect.width > 0 && rect.right <= window.innerWidth; }), viewport: window.innerWidth, scrollWidth: document.documentElement.scrollWidth }; });
      assert.equal(layout.leaderDisplay, "none", `${width}px hides the leadership KPI on mobile`); assert.equal(layout.visible, 6, `${width}px shows six mobile KPIs`); assert.ok(layout.cardsInsideViewport, `${width}px keeps every visible KPI inside the viewport`);
      if (width === 320) assert.ok(layout.scrollWidth <= layout.viewport, "320px has no document horizontal overflow");
    }
    t.diagnostic("PHONE widths 320/375/390/430: six visible KPIs and 320px overflow assertions executed");
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.locator(".pd-preview tbody tr").count(), 3);
    await selectValue(page, ".pd-filter select", "叶孝彤");
    await waitFor(page, "[...document.querySelectorAll('.pd-kpi')].find((card) => card.textContent.includes('未关闭问题'))?.querySelector('strong')?.textContent.trim() === '2'", "problem KPI owner filter");
    assert.equal(await page.locator(".pd-preview tbody tr").count(), 2);

    await click(page, '.mobile-bottom-nav button[aria-label="管理层驾驶舱"]'); await waitFor(page, "Boolean(document.querySelector('.cockpit-filter'))", "cockpit");
    const cockpitOwner = page.locator(".cockpit-filter label").filter({ hasText: "对账负责人" }).locator("select");
    assert.equal((await metrics(page, ".metric-card"))["未解决差额"], "24万");
    await cockpitOwner.selectOption("叶孝彤");
    await waitFor(page, "[...document.querySelectorAll('.metric-card')].find((card) => card.textContent.includes('未解决差额'))?.querySelector('b')?.textContent.trim() === '16万'", "cockpit unresolved amount owner filter");
    await click(page, ".metric-card", "未解决差额"); await waitFor(page, "Boolean(document.querySelector('.cockpit-detail-dialog'))", "unresolved balance drill-down");
    assert.match(await page.locator(".cockpit-detail-head h2").textContent(), /待解决清单/); assert.match(await page.locator(".cockpit-detail-head p").textContent(), /2 条记录/);
    await click(page, ".modal-close");
    await cockpitOwner.selectOption("全部");
    await waitFor(page, "[...document.querySelectorAll('.metric-card')].find((card) => card.textContent.includes('未解决差额'))?.querySelector('b')?.textContent.trim() === '24万'", "cockpit clear owner filter");
    await cockpitOwner.selectOption("叶孝彤");
    await page.locator(".cockpit-filter label").filter({ hasText: /^区域/ }).locator("select").selectOption("南京");
    await waitFor(page, "[...document.querySelectorAll('.metric-card')].find((card) => card.textContent.includes('未解决差额'))?.querySelector('b')?.textContent.trim() === '10万'", "cockpit region plus owner filter");

    await click(page, '.mobile-bottom-nav button[aria-label="未解决客户跟进"]'); await waitFor(page, "Boolean(document.querySelector('.uf-mobile-owner select'))", "mobile follow-up owner control");
    assert.match(await page.locator(".uf-tabs button").first().textContent(), /3/);
    await selectValue(page, ".uf-mobile-owner select", "叶孝彤"); await waitFor(page, "document.querySelector('.uf-tabs button').textContent.includes('2')", "follow-up tab count owner filter");
    assert.equal(await page.locator(".uf-mobile-item").count(), 2);
    await click(page, ".uf-mobile-regions button", "南京"); await waitFor(page, "document.querySelector('.uf-tabs button').textContent.includes('1')", "follow-up region plus owner filter");
    assert.equal(await page.locator(".uf-mobile-item").count(), 1);
    await selectValue(page, ".uf-mobile-owner select", "全部"); await click(page, ".uf-mobile-regions button", "全部区域");
    await waitFor(page, "document.querySelector('.uf-tabs button').textContent.includes('3')", "mobile filter clear restore"); assert.equal(await page.locator(".uf-mobile-item").count(), 3);
    assert.ifError(mobile.fixtureError()); assert.deepEqual(mobile.browserErrors, []);
    t.diagnostic("PHONE owner + region filters, cockpit 24/16/10万, drill-through and clear/restore assertions executed");
  } finally {
    await browser?.close();
    if (server?.exitCode === null) { server.kill(); await Promise.race([once(server, "exit"), delay(5_000)]); }
    await rm(workerState, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
  }
});

test("mobile account area logs out and revisits require login; PC retains its exit button", { timeout: 120_000 }, async () => {
  const port = await freePort();
  const state = await mkdtemp(path.join(os.tmpdir(), "recon-mobile-logout-"));
  let server, browser;
  try {
    server = await startTestServer(port, state);
    browser = await startBrowser();
    for (const width of [1440, 390, 375, 320]) {
      for (const admin of [true, false]) {
        const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width <= 760, hasTouch: width <= 760 });
        let revoked = false, deletes = 0;
        await context.addCookies([{ name: "recon_session", value: "logout-fixture", url: `http://localhost:${port}`, httpOnly: true, sameSite: "Strict", expires: Math.floor(Date.now()/1000) + 2592000 }]);
        await context.route("**/api/**", async route => {
          const request = route.request();
          if (new URL(request.url()).pathname === "/api/auth/me") {
            if (request.method() === "DELETE") {
              revoked = true; deletes++;
              await route.fulfill({ json: { ok: true }, headers: { "set-cookie": "recon_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0" } });
            } else {
              const valid = !revoked && request.headers().cookie?.includes("recon_session=logout-fixture");
              const user = responseFor(request.url()).user;
              if (!admin) Object.assign(user, { accountId: "REGION_NANJING", name: "南京", accountType: "REGION_ACCOUNT", regionScope: { kind: "SELECTED", regions: ["南京"] } });
              await route.fulfill({ json: { user: valid ? user : null } });
            }
          } else await route.fulfill({ json: responseFor(request.url()) });
        });
        const page = await context.newPage();
        await page.goto(`http://localhost:${port}`);
        await page.waitForSelector(".current-year-linked-summary:not([aria-busy])");
        const mobile = page.locator(".mobile-account-bar");
        if (width > 760) {
          assert.equal(await mobile.isVisible(), false);
          assert.equal(await page.getByRole("button", { name: "退出", exact: true }).isVisible(), true);
          await page.getByRole("button", { name: "退出", exact: true }).click();
        } else {
          assert.equal(await mobile.isVisible(), true);
          assert.equal(await mobile.locator("span").innerText(), admin ? "合成测试管理员" : "南京");
          const box = await mobile.getByRole("button", { name: "退出登录", exact: true }).boundingBox();
          assert.ok(box.x >= 0 && box.x + box.width <= width && box.y < 200);
          if (process.env.MOBILE_LOGOUT_EVIDENCE_DIR) await page.screenshot({ path: path.join(process.env.MOBILE_LOGOUT_EVIDENCE_DIR, `logout-${width}-${admin ? "admin" : "region"}.png`) });
          await mobile.getByRole("button", { name: "退出登录", exact: true }).click();
        }
        await page.waitForSelector(".account-login-form");
        assert.equal(deletes, 1);
        assert.equal((await context.cookies()).some(cookie => cookie.name === "recon_session"), false);
        await page.reload();
        await page.waitForSelector(".account-login-form");
        assert.equal(await page.locator(".app-shell:not(.app-shell-loading)").count(), 0);
        await context.close();
      }
    }
  } finally {
    await browser?.close();
    if (server) {
      if (process.platform === "win32") {
        const killer = spawn("taskkill", ["/PID", String(server.pid), "/T", "/F"], { stdio: "ignore" });
        await once(killer, "exit");
      } else server.kill();
    }
    // Each state directory is isolated under the OS temporary directory.
  }
});

test("quarter text, three detail status labels and explicit invoice selection work on PC and phones", { timeout: 120_000 }, async () => {
  const port = await freePort(), state = await mkdtemp(path.join(os.tmpdir(), "recon-four-business-"));
  let server, browser;
  try {
    server = await startTestServer(port, state); browser = await startBrowser();
    for (const width of [1440, 1280, 1100, 390, 375, 320]) {
      const context = await browser.newContext({ viewport:{width,height:900}, isMobile:width<=760, hasTouch:width<=760 });
      await context.route("**/api/**", async route => {
        const url = new URL(route.request().url()); let result;
        if (url.pathname.endsWith("/ledger/resolve")) result={results:[{invoiceNumber:"DUPLICATE-TEST",status:"ambiguous",invoiceDate:null,invoiceAmount:null,candidateDates:["2026-04-01"],candidates:[100,50].map((amount,i)=>({id:`00000000-0000-4000-8000-00000000000${i+1}`,invoiceNumber:"DUPLICATE-TEST",invoiceDate:"2026-04-01",invoiceAmount:amount.toFixed(2),datasetId:"fixture",datasetType:"HISTORICAL_BASE"}))}]};
        else if(url.pathname.endsWith("/ledger/verify")) {
          const body=route.request().postDataJSON();
          assert.equal(body.selectedRecordIds.length,2); assert.equal(body.amount,"150.00"); assert.equal(body.invoiceDate,"2026-04-01");
          result={status:"matched",matched:true};
        } else {
          result=responseFor(url.href);
          if(url.pathname.endsWith("/reconciliations")) result={...result,reconciliations:result.reconciliations.map((row,i)=>({...row,reconciliationStatus:["已对清","未对清","未对账"][i],customerBookAmount:i===2?null:row.customerBookAmount}))};
        }
        await route.fulfill({json:result});
      });
      const page=await context.newPage(); await page.goto(`http://localhost:${port}`);
      await page.waitForSelector(".q1-actions:not([aria-busy])");
      const text=await page.locator(".q1-actions").innerText();
      assert.ok(text.includes("2026 Q2")); assert.ok(!text.includes("26年1季度"));
      const nav=page.locator(width<=760?".mobile-bottom-nav":".side-nav nav");
      await nav.getByRole("button",{name:"本季度对账详细情况",exact:true}).click();
      const list=page.locator(width<=760?".mobile-reconciliation-list":".local-table");
      await list.locator(".status-badge").first().waitFor();
      assert.deepEqual(await list.locator(".status-badge").allTextContents(),["对清","未对清","未对账"]);
      assert.equal(await list.locator(".status-badge.is-cleared").count(),1);
      assert.equal(await list.locator(".status-badge.is-uncleared").count(),1);
      assert.equal(await list.locator(".status-badge.is-unreconciled").count(),1);
      if(process.env.FOUR_BUSINESS_EVIDENCE_DIR) await page.screenshot({path:path.join(process.env.FOUR_BUSINESS_EVIDENCE_DIR,`detail-${width}.png`)});
      await list.getByRole("button",{name:"填写",exact:true}).first().click();
      await page.locator(".difference-summary-row button").first().click();
      await page.getByPlaceholder("填写发票号码",{exact:true}).first().fill("DUPLICATE-TEST");
      await page.getByPlaceholder("填写发票号码",{exact:true}).first().blur();
      const picker=page.getByRole('dialog',{name:'选择发票记录',exact:true});await picker.waitFor();
      assert.equal(await picker.getByRole('checkbox').count(),2);await picker.getByRole('button',{name:'全选',exact:true}).click();await picker.getByRole('button',{name:'确认选择',exact:true}).click();
      await page.waitForFunction(()=>document.querySelector('.difference-detail-drawer input[type="number"]')?.value==="150.00");
      assert.equal(await page.locator('.difference-detail-drawer input[type="date"]').first().inputValue(),"2026-04-01");
      await page.getByText("往来明细核验：正确",{exact:true}).waitFor();
      if(process.env.FOUR_BUSINESS_EVIDENCE_DIR) await page.screenshot({path:path.join(process.env.FOUR_BUSINESS_EVIDENCE_DIR,`invoice-${width}.png`)});
      await context.close();
    }
  } finally {
    await browser?.close();
    if(server && process.platform==="win32"){
      const child=spawn("taskkill",["/PID",String(server.pid),"/T","/F"],{stdio:"ignore"});
      await once(child,"exit");
    } else server?.kill();
  }
});
