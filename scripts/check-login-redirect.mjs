import { chromium } from "playwright-core";
import Database from "better-sqlite3";
import { hash } from "@node-rs/argon2";
import { randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const baseUrl = process.env.CHECK_BASE_URL || "http://localhost:3000";
const actionOrigin = process.env.CHECK_ACTION_ORIGIN;
const url = new URL(baseUrl);
if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || !process.env.DATABASE_PATH) {
  throw new Error("登录测试只允许本机隔离服务与显式指定的临时库。");
}
const filename = realpathSync(process.env.DATABASE_PATH);
const relative = path.relative(realpathSync(tmpdir()), filename);
if (relative.startsWith("..") || path.isAbsolute(relative) || !/^(fortress-|fort-ui-)/.test(relative)) {
  throw new Error("请指定临时目录下的回归测试数据库。");
}
const username = "__test_" + randomBytes(8).toString("hex");
const password = randomBytes(24).toString("hex");
const db = new Database(filename, { fileMustExist: true });

db.pragma("foreign_keys = ON");
const passwordHash = await hash(password);
const userId = Number(db.prepare(`
  INSERT INTO users (
    username, display_name, password_hash, role, account_type,
    note, is_active, must_change_password
  ) VALUES (?, ?, ?, 'member', 'guest', ?, 1, 0)
`).run(username, "登录跳转测试", passwordHash, "自动回归测试临时账号").lastInsertRowid);

const edgePath = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const browser = await chromium.launch({ executablePath: edgePath, headless: true });
const context = await browser.newContext();
const page = await context.newPage();
const events = [];
let packageDocumentRequests = 0;

if (actionOrigin) {
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.continue();
    await route.continue({ headers: { ...request.headers(), origin: actionOrigin } });
  });
}

page.on("console", (message) => events.push(`console:${message.type()}:${message.text()}`));
page.on("pageerror", (error) => events.push(`pageerror:${error.stack || error.message}`));
page.on("request", (request) => {
  const url = new URL(request.url());
  if (url.origin === new URL(baseUrl).origin && url.pathname === "/packages") {
    events.push(`request:/packages:${request.resourceType()}`);
  }
  if (url.origin === new URL(baseUrl).origin && url.pathname === "/packages" && request.resourceType() === "document") {
    packageDocumentRequests += 1;
  }
});
page.on("response", (response) => {
  const url = new URL(response.url());
  if (url.origin === new URL(baseUrl).origin) {
    const redirect = response.headers()["x-action-redirect"];
    events.push(`response:${response.status()}:${url.pathname}${redirect ? `:x-action-redirect=${redirect}` : ""}`);
  }
});

try {
  await page.goto(`${baseUrl}/packages`, { waitUntil: "networkidle" });
  if (new URL(page.url()).pathname !== "/login") {
    throw new Error(`匿名访问 /packages 后未进入 /login，实际为 ${page.url()}`);
  }

  packageDocumentRequests = 0;
  await page.getByRole("textbox", { name: "组织账号" }).fill(username);
  await page.getByLabel("通行口令").fill(password);
  const actionResponsePromise = page.waitForResponse((response) =>
    response.request().method() === "POST" && new URL(response.url()).pathname === "/login"
  );
  await page.getByRole("button", { name: "登录并进入内部" }).click();
  const actionResponse = await actionResponsePromise;
  if (!actionResponse.ok()) throw new Error(`登录失败 ${actionResponse.status()}`);
  await page.waitForURL((url) => url.pathname === "/packages", { timeout: 15_000 });
  await page.locator("#today-package").waitFor({ state: "visible", timeout: 15_000 });
  if (packageDocumentRequests !== 1) {
    throw new Error(`登录成功后应完整加载 /packages 文档，实际文档请求数为 ${packageDocumentRequests}`);
  }
  console.log("Login redirect regression passed.");
} catch (error) {
  console.error(events.join("\n"));
  throw error;
} finally {
  await context.close();
  await browser.close();
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
  db.prepare("DELETE FROM users WHERE id = ?").run(userId);
  db.close();
}
