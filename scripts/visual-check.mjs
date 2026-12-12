// Run after a local production build. Nothing in this script connects to a
// pre-existing server, accepts a database argument, or uses an existing login.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";
import { chromium } from "playwright-core";

const root = process.cwd();
const output = path.join(root, "artifacts", "visual-check");
const password = randomBytes(24).toString("hex");
const testRoot = await fs.realpath(os.tmpdir());
const temporary = await fs.mkdtemp(path.join(testRoot, "fortress-visual-"));
const databasePath = path.join(temporary, "visual.db");
let server, browser, origin;
const desktop = { width: 1440, height: 960 };
const mobile = { width: 390, height: 844 };

async function startFixture() {
  // Copy the minimal release, never project data, uploads or environment files.
  for (const [source, destination] of [
    [".next/standalone/.next", ".next"],
    [".next/standalone/node_modules", "node_modules"],
    [".next/standalone/server.js", "server.js"],
    [".next/standalone/package.json", "package.json"],
    [".next/static", ".next/static"],
    ["public/assets", "public/assets"]
  ]) {
    await fs.cp(path.join(root, source), path.join(temporary, destination), {
      recursive: true, dereference: true,
      filter: file => !/^(?:\.env(?:\..*)?|.*\.(?:db|sqlite3?)(?:-.*)?)$/i.test(path.basename(file))
    });
  }
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  origin = "http://127.0.0.1:" + port;
  const marker = "visual-" + randomBytes(12).toString("hex") + ".txt";
  await fs.writeFile(path.join(temporary, "public", marker), marker, { flag: "wx" });
  const env = Object.fromEntries(["PATH", "SystemRoot", "USERPROFILE", "TEMP", "TMP", "HOME"]
    .filter(key => process.env[key]).map(key => [key, process.env[key]]));
  server = spawn(process.execPath, ["server.js"], {
    cwd: temporary, windowsHide: true, stdio: "ignore",
    env: { ...env, NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: String(port),
      DATABASE_PATH: databasePath, INITIAL_PASSWORD: password, ALLOW_DATABASE_INIT: "1",
      NEXT_TELEMETRY_DISABLED: "1", npm_lifecycle_event: "visual-check" }
  });
  for (let attempt = 0; attempt < 80; attempt++) {
    assert.equal(server.exitCode, null, "隔离测试服务启动失败");
    const response = await fetch(origin + "/" + marker, { redirect: "manual", signal: AbortSignal.timeout(1200) }).catch(() => null);
    if (response) {
      assert.equal(await response.text(), marker, "不是本次启动的测试服务，停止操作");
      return;
    }
    await delay(250);
  }
  throw new Error("隔离服务启动超时");
}

function seedTestWeeks() {
  const db = new Database(databasePath, { fileMustExist: true });
  try {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const now = new Date(today + "T00:00:00Z");
    const weekday = (now.getUTCDay() + 1) % 7;
    const saturday = offset => new Date(+now + (offset - weekday) * 86400000).toISOString().slice(0, 10);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM users").get().n, 30);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM weeks").get().n, 1);
    const first = db.prepare("SELECT id FROM weeks").get().id;
    return db.transaction(() => {
      db.prepare("UPDATE users SET must_change_password = 0").run();
      db.prepare("INSERT INTO users (username,display_name,password_hash,account_type,must_change_password) SELECT '视觉游客','视觉游客',password_hash,'guest',0 FROM users WHERE role='admin' LIMIT 1").run();
      db.prepare("UPDATE weeks SET event_date = ? WHERE id = ?").run(saturday(-14), first);
      const addWeek = db.prepare("INSERT INTO weeks (title,event_date,status) VALUES (?,?,'published')");
      const copyScores = db.prepare("INSERT INTO weekly_scores (week_id,user_id,score) SELECT ?,user_id,score FROM weekly_scores WHERE week_id=?");
      for (const offset of [-7, 0]) {
        const id = addWeek.run(offset ? "上期测试周" : "今日测试周", saturday(offset)).lastInsertRowid;
        copyScores.run(id, first);
      }
      const current = db.prepare("SELECT id FROM weeks WHERE event_date=?").get(saturday(0)).id;
      db.prepare("UPDATE weekly_scores SET score=192 WHERE week_id=? AND user_id=(SELECT id FROM users WHERE roster_order=2)").run(current);
      const total = db.prepare("SELECT SUM(score) AS n FROM weekly_scores WHERE week_id=?").get(current).n;
      return { current, first, weekday, total, nextDate: saturday(7) };
    })();
  } finally {
    db.close();
  }
}

async function newPage(viewport) {
  const context = await browser.newContext({ baseURL: origin, viewport, deviceScaleFactor: 1, reducedMotion: "reduce" });
  await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  return page;
}

async function go(page, target) {
  const response = await page.goto(target, { waitUntil: "networkidle" });
  assert.equal(response?.status(), 200, target + " 页面加载失败");
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, target + " 整页横向溢出");
}

async function snap(page, name, fullPage = false) {
  await page.screenshot({ path: path.join(output, name + ".png"), fullPage, animations: "disabled" });
}

async function signIn(page, username, expected = "/home") {
  if (new URL(page.url()).pathname !== "/login") await go(page, "/login");
  await page.locator(".login-form input[name=username]").fill(username);
  await page.locator(".login-form input[name=password]").fill(password);
  await page.locator(".login-button").click();
  await page.waitForURL(url => url.pathname === expected, { waitUntil: "load" });
}

async function checkSiteIcons(page) {
  const icons = await page.evaluate(async () => {
    const links = [...document.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]')];
    const manifest = await fetch(document.querySelector('link[rel="manifest"]').href).then(r => r.json());
    const urls = [...links.map(link => link.href), ...manifest.icons.map(icon => icon.src)];
    return Promise.all(urls.map(async url => {
      const image = new Image();
      image.src = url;
      await image.decode();
      return [new URL(image.src).pathname, image.naturalWidth, image.naturalHeight];
    }));
  });
  for (const [path, size] of [["/favicon.ico", null], ["/icon.svg", null], ["/apple-icon.png", 180],
    ["/assets/shinobi-192.png", 192], ["/assets/shinobi-512.png", 512]]) {
    assert.ok(icons.some(([src, w, h]) => src === path && w === h && w > 0 && (!size || size === w)),
      "图标缺失或尺寸不符：" + path + " " + JSON.stringify(icons));
  }
}

async function checkPublic(page, phone) {
  const size = phone ? "mobile" : "desktop";
  await go(page, "/");
  await checkSiteIcons(page);
  await page.getByRole("heading", { name: "火影手游资料库" }).waitFor();
  await page.getByRole("navigation", { name: "公开导航" }).waitFor();
  assert.equal(await page.getByRole("link", { name: "组织登录" }).getAttribute("href"), "/login");
  assert.equal(await page.getByRole("link", { name: "查询强化与分解" }).getAttribute("href"), "/accessories");
  assert.equal(await page.locator(".hero-series-list a").count(), 4);
  await snap(page, "public-home-" + size, true);
  await page.locator(".hero-series-list a").filter({ hasText: "苍穹" }).click();
  await page.locator("#enhancement-series-title").filter({ hasText: "苍穹" }).waitFor();
  await go(page, "/accessories");
  await page.getByRole("heading", { name: "饰品强化与分解", level: 1 }).waitFor();
  await page.getByRole("link", { name: "组织登录" }).waitFor();
  const select = page.locator(".compact-series select");
  const redSoul = page.locator(".enhancement-series-group button").filter({ hasText: "赤魂" });
  if (phone) {
    assert.equal(await select.locator("option").count(), 14);
    await select.selectOption("red-soul");
  } else await redSoul.click();
  const other = page.getByRole("button", { name: "其他部位", exact: true });
  await other.click();
  if (!phone) await redSoul.click();
  assert.equal(await other.getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator(".enhancement-summary.dismantle dd").last().innerText(), "45");
  await snap(page, "accessories-" + size, true);
  await go(page, "/accessories?view=magic");
  await page.getByRole("spinbutton", { name: "输入抗魔值" }).fill(phone ? "54351" : "29161");
  await page.locator(".enhancement-antimagic-result strong").filter({ hasText: phone ? "云迹" : "祈愿" }).waitFor();
  assert.equal(await page.locator(".enhancement-basic-table tbody tr").count(), 14);
  await go(page, "/login");
  await checkSiteIcons(page);
  await page.getByText("欢迎归队").waitFor();
  assert.equal(await page.getByText(/初始密码|默认密码/).count(), 0);
  for (const width of phone ? [360, 390] : [901, 1024, 1280, 1920, 2560, 1440]) {
    await page.setViewportSize({ width, height: phone ? 844 : 1000 });
    const fits = await page.locator(".login-story h1 span, .login-story h1 em").evaluateAll(items =>
      items.length === 2 && items.every(el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1));
    assert.ok(fits, "登录文案隐藏或溢出：" + width);
    if (width === 1920) await snap(page, "login-wide");
  }
  await snap(page, "login-" + size, true);
}

async function checkScores(page, size, fixture) {
  await go(page, "/scores");
  assert.equal(await page.locator(".battle-stats .stat-card strong").innerText(), fixture.total.toLocaleString("zh-CN"));
  assert.deepEqual((await page.locator(".battle-podium article > span:first-child").allTextContents()).slice(0, 3), ["#1", "#1", "#3"]);
  const records = page.locator(".score-table tbody tr");
  assert.equal(await records.count(), 30);
  assert.match(await records.first().innerText(), /是溅诗啊/);
  assert.deepEqual(await records.first().locator(".round-badge").allTextContents(), ["第 1 轮", "第 2 轮"]);
  const barScores = page.locator(".chart-bar .bar-score-label");
  assert.equal(await barScores.count(), 30);
  assert.equal(await barScores.first().innerText(), "192");
  assert.ok(await barScores.evaluateAll(nodes => nodes.every(el =>
    el.getBoundingClientRect().right <= el.closest(".visualization-panel").getBoundingClientRect().right + 1)));
  assert.ok(await page.locator(".chart-bar").evaluate(el => el.scrollHeight <= el.clientHeight + 1));
  await snap(page, "scores-" + size, true);
  await page.getByRole("button", { name: "选择统计周" }).click();
  await page.locator(".week-menu").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".week-menu").waitFor({ state: "hidden" });
  await page.getByRole("searchbox", { name: "搜索组员" }).fill("DTB");
  assert.equal(await records.count(), 1);
  await page.getByRole("button", { name: "定位我" }).click();
  await page.locator(".battle-self").waitFor();
  assert.equal(await records.count(), 30);
  await page.getByRole("tab", { name: "组织雷达" }).click();
  await page.locator(".chart-radar svg.recharts-surface").first().waitFor();
}

async function checkPackages(page, phone, size, fixture) {
  await go(page, "/packages");
  const tabs = page.locator(".package-day-tab");
  assert.equal(await tabs.count(), 8);
  assert.equal(await page.locator(".package-day-tab.active").getAttribute("id"), "dispatch-tab-" + fixture.weekday);
  assert.ok(await page.locator(".package-day-tabs").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  assert.equal(await page.locator(".dispatch-cycles a").count(), fixture.weekday === 0 ? 2 : 0);
  assert.equal(await page.locator(".package-day-card").count(), 1);
  const seats = page.locator(".today-package-seat:not(.empty-slot)");
  assert.equal(await seats.count(), 5);
  const rows = await seats.evaluateAll(nodes => new Set(nodes.map(el => Math.round(el.getBoundingClientRect().top))).size);
  assert.equal(rows, phone ? 5 : 1);
  assert.ok(await seats.locator("strong").evaluateAll(names => names.every(el => parseFloat(getComputedStyle(el).fontSize) >= 17)));
  await snap(page, "packages-" + size);
  const review = page.locator(".dispatch-action > button");
  if (await review.count()) {
    await review.click();
    await page.locator(".dispatch-dialog[open]").waitFor();
    assert.equal(await page.locator(".dispatch-dialog li").count(), 5);
    await snap(page, "package-review-" + size);
    await page.keyboard.press("Escape");
    await page.locator(".dispatch-dialog").waitFor({ state: "hidden" });
  } else {
    await page.locator(".dispatch-heading b.sent").waitFor();
  }
  let count = 0;
  for (const tab of await tabs.all()) {
    await tab.click();
    assert.equal(await tab.getAttribute("aria-selected"), "true");
    count += await seats.count();
  }
  assert.equal(count, 40);
  await go(page, "/packages?week=" + fixture.first);
  assert.match(await page.locator(".dispatch-banner").innerText(), /本期已结束/);
  assert.equal(await review.count(), 0);
}

async function checkReports(page, size) {
  await go(page, "/reports");
  await page.getByRole("heading", { name: "本周亮点" }).waitFor();
  assert.deepEqual((await page.locator(".report-top-list > div > span:first-child").allTextContents()).slice(0, 3), ["#1", "#1", "#3"]);
  const href = await page.getByRole("link", { name: "下载本周战报图" }).getAttribute("href");
  assert.match(href, /^\/api\/reports\/\d+\/image$/);
  const response = page.waitForResponse(r => new URL(r.url()).pathname === href);
  await page.getByRole("button", { name: "预览战报图" }).click();
  const report = await response;
  assert.equal(report.status(), 200);
  assert.match(report.headers()["content-type"], /^image\/png/);
  await fs.writeFile(path.join(output, "weekly-report-share.png"), await report.body());
  await page.locator(".report-preview img").waitFor();
  await page.getByRole("button", { name: "关闭预览" }).click();
  await snap(page, "report-" + size, true);
  await go(page, "/compare");
  await page.locator(".comparison-selects select").first().waitFor();
  assert.equal(await page.locator(".comparison-selects select").count(), 3);
  const rank = page.getByRole("button", { name: "排名趋势" });
  await rank.click();
  assert.equal(await rank.getAttribute("aria-pressed"), "true");
  await snap(page, "compare-" + size);
  await go(page, "/profile");
  for (const name of ["个人信息", "我的战绩轨迹", "最近分数变动"]) {
    await page.getByRole("heading", { name, exact: true }).waitFor();
  }
  await snap(page, "profile-" + size, true);
}

async function checkAdmin(page, phone, size, fixture) {
  await go(page, "/admin");
  assert.equal(await page.locator(".aw-tabs a").count(), 4);
  assert.equal(await page.locator(".week-management-list").evaluate(el => getComputedStyle(el).overflowY), "auto");
  await page.locator(".week-rename-button").first().waitFor();
  await page.getByRole("link", { name: "下载标准模板" }).waitFor();
  assert.match(await page.locator(".aw-target").innerText(), /今日测试周/);
  assert.equal(await page.locator("#new-week input[name=eventDate]").inputValue(), fixture.nextDate);
  await snap(page, "admin-settle-" + size, true);
  await go(page, "/admin?tab=scores&week=" + fixture.current);
  const row = page.locator(".aw-score-row").first();
  if (phone) await row.locator(".aw-identity.aw-narrow").click();
  const score = row.locator(".score-input");
  await score.waitFor();
  assert.equal(await score.inputValue(), "192");
  assert.ok((await score.boundingBox()).width >= 65);
  assert.equal(await row.locator(".deduction-input").getAttribute("min"), "-99");
  await page.locator(phone ? ".aw-score-row.is-open .aw-save-person" : ".aw-all").waitFor();
  await snap(page, "admin-scores-" + size);
  await go(page, "/admin?tab=accounts");
  const toggle = page.locator(".add-member-card > button");
  if (await toggle.isVisible()) await toggle.click();
  await page.locator(".add-member-card input[name=displayName]").waitFor();
  assert.equal(await page.locator("input[name=initialPassword]").getAttribute("minlength"), "8");
  await page.locator("select[name=accountType]").selectOption("guest");
  const member = page.locator(".admin-member").filter({ hasText: "DTB" });
  const before = await member.boundingBox();
  await member.getByRole("button", { name: "管理账号" }).click();
  await page.locator(".member-actions-popover .delete-account-button").waitFor();
  assert.equal((await member.boundingBox()).height, before.height);
  await snap(page, "admin-menu-" + size);
  await page.keyboard.press("Escape");
  await page.locator(".member-actions-popover").waitFor({ state: "hidden" });
  await go(page, "/admin?tab=logs");
  await page.getByRole("heading", { name: "本周导入批次" }).waitFor();
}

async function checkApp(page, phone, fixture) {
  const size = phone ? "mobile" : "desktop";
  await page.getByRole("heading", { name: "今日发包提醒" }).waitFor();
  await page.getByRole("heading", { name: "下一目标" }).waitFor();
  assert.equal(await page.locator(".brief-days a").count(), 8);
  await snap(page, "home-" + size, true);
  if (phone) {
    const nav = page.locator(".mobile-primary-nav");
    assert.equal(await nav.locator("a, button").count(), 4);
    const more = nav.getByRole("button", { name: "更多", exact: true });
    const menu = page.locator("dialog.mobile-more-backdrop[open]");
    assert.equal(await more.evaluate(el => el.classList.contains("active")), false);
    await more.click();
    await menu.waitFor();
    assert.ok((await menu.boundingBox()).width <= page.viewportSize().width);
    await snap(page, "mobile-navigation");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    await more.click();
    await page.getByRole("button", { name: "关闭更多菜单" }).click();
    await menu.waitFor({ state: "hidden" });
    await more.click();
  } else {
    assert.equal(await page.locator(".sidebar-nav a.active").getAttribute("href"), "/home");
  }
  const navigation = phone ? page.getByRole("dialog", { name: "更多功能" }) : page.getByRole("navigation", { name: "主导航", exact: true });
  const library = navigation.getByRole("link", { name: "木叶资料卷轴", exact: true });
  assert.equal(await library.getAttribute("href"), "/");
  assert.equal(await library.evaluate(el => el.classList.contains("active")), false);
  await library.click();
  await page.waitForURL(origin + "/");
  const publicNav = page.getByRole("navigation", { name: "公开导航" });
  assert.equal(await publicNav.getByRole("link", { name: "饰品资料" }).getAttribute("href"), "/accessories");
  assert.equal(await publicNav.getByRole("link", { name: "木叶快报" }).getAttribute("href"), "/news");
  await checkScores(page, size, fixture);
  await checkPackages(page, phone, size, fixture);
  await checkReports(page, size);
  await checkAdmin(page, phone, size, fixture);
}

try {
  await fs.mkdir(output, { recursive: true });
  await startFixture();
  const executablePath = process.env.VISUAL_BROWSER_PATH ??
    (process.platform === "win32" ? "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" : "/usr/bin/chromium");
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await newPage(desktop);
  const phone = await newPage(mobile);
  await checkPublic(page, false);
  await checkPublic(phone, true);
  await go(phone, "/scores");
  assert.equal(new URL(phone.url()).pathname, "/login");
  await signIn(phone, "是溅诗啊", "/profile");
  await phone.locator(".onboarding input[name=currentPassword]").waitFor();
  await snap(phone, "first-login-mobile");
  await phone.locator(".onboarding input[name=currentPassword]").fill(password);
  const updated = randomBytes(22).toString("hex");
  for (const name of ["newPassword", "confirmPassword"]) {
    await phone.locator(`.onboarding input[name=${name}]`).fill(updated);
  }
  await phone.locator(".onboarding button[type=submit]").click();
  await phone.waitForURL(url => url.pathname === "/login" && url.searchParams.get("changed") === "1");
  assert.equal(new URL(phone.url()).searchParams.get("next"), "/scores");
  await phone.context().clearCookies();
  await go(phone, "/login");
  const fixture = seedTestWeeks();
  await signIn(page, "九天惊落");
  await signIn(phone, "九天惊落");
  await checkApp(page, false, fixture);
  await checkApp(phone, true, fixture);
  await go(page, "/admin");
  await page.locator("#new-week input[name=title]").fill("视觉回归新周");
  await page.locator("#new-week button[type=submit]").click();
  const target = page.locator(".aw-target").filter({ hasText: "视觉回归新周" });
  await target.waitFor();
  assert.match(await target.innerText(), /草稿/);
  assert.ok((await target.innerText()).includes(fixture.nextDate));
  await page.locator(".week-management-list .current .week-delete-button").waitFor();
  const guest = await newPage(mobile);
  await signIn(guest, "视觉游客");
  await guest.locator(".brief-links").waitFor();
  assert.equal(await guest.locator(".brief-days").count(), 0);
  await snap(guest, "guest-home", true);
  await go(guest, "/profile");
  await guest.locator(".guest-profile").waitFor();
  assert.equal(await guest.locator("input[type=password], input[type=file]").count(), 0);
  await go(guest, "/packages");
  assert.equal(await guest.locator(".dispatch-action").count(), 0);
  await guest.locator(".week-picker").click();
  await guest.locator(".week-menu").waitFor();
  assert.doesNotMatch(await guest.locator(".week-menu").innerText(), /视觉回归新周/);
  console.log("桌面、手机和游客视觉回归通过。截图：" + output);
} finally {
  try {
    await browser?.close();
  } finally {
    if (server?.pid && server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, "exit");
      server.kill();
      await stopped;
    }
    if (path.dirname(temporary) === testRoot && /^fortress-visual-[\w-]{6}$/.test(path.basename(temporary))
      && await fs.realpath(temporary) === temporary) {
      await fs.rm(temporary, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
