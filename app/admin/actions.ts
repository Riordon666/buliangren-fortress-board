"use server";

import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import readExcelFile from "read-excel-file/node";
import { z } from "zod";
import { requireAdmin, revokeUserSessions, writeAuditLog } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getShanghaiDate } from "@/lib/data";
import {
  commitImport, editScores, parseScore, previewImport, SettlementError, undoableImport, undoImport,
  type ImportPreview, type ImportRow, type SaveResult
} from "@/lib/admin-settlement";
import { hashPassword } from "@/lib/password";
import { backupDirectory, uploadDirectory } from "@/lib/storage-paths";

export type AdminFormState = { error?: string; success?: string; createdWeekId?: number };

const scoreHeaderNames = new Set(["成员", "组员", "游戏昵称", "昵称"]);
const scoreHeaderValues = new Set(["分数", "总分"]);

function cellText(value: unknown) {
  return typeof value === "string" ? value.trim() : value == null ? "" : String(value).trim();
}

function normalizedMemberName(value: string) {
  return value.normalize("NFKC").toLocaleLowerCase("zh-CN");
}

async function pruneAutomaticBackups(directory: string, keep = 30) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  // Manual and deployment backups can share this directory. Only rotate files generated here.
  const generated = /^naruto-fortress-before-(?:import|undo|delete-week-\d+)-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)(?:-[0-9a-f-]{36})?\.db$/;
  const backups = entries.flatMap(entry => {
    const match = entry.isFile() ? entry.name.match(generated) : null;
    return match ? [{ name: entry.name, stamp: match[1] }] : [];
  }).sort((a, b) => b.stamp.localeCompare(a.stamp));
  await Promise.all(backups.slice(keep).map(({ name }) => fs.unlink(path.join(directory, name)).catch(() => undefined)));
}

const memberSchema = z.object({
  displayName: z.string().trim().min(1, "请输入游戏昵称。").max(40),
  initialPassword: z.string().min(8, "初始密码至少需要8位。").max(128, "初始密码不能超过128位。"),
  accountType: z.enum(["member", "guest"]),
  note: z.string().trim().max(30).optional()
});

export async function addMemberAction(_state: AdminFormState, formData: FormData): Promise<AdminFormState> {
  const admin = await requireAdmin();
  const parsed = memberSchema.safeParse({
    displayName: formData.get("displayName"),
    initialPassword: formData.get("initialPassword"),
    accountType: formData.get("accountType") || "member",
    note: formData.get("note") || undefined
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message.trim() };

  const db = getDb();
  const exists = db.prepare("SELECT id FROM users WHERE username = ? COLLATE NOCASE AND deleted_at IS NULL").get(parsed.data.displayName);
  if (exists) return { error: "这个登录账号已经存在。" };

  const passwordHash = await hashPassword(parsed.data.initialPassword);
  const currentDate = getShanghaiDate();
  let userId = 0;
  db.transaction(() => {
    const result = db.prepare(`
      INSERT INTO users (
        username, display_name, password_hash, account_type, note, roster_order, must_change_password
      ) VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(roster_order), 0) + 1 FROM users), ?)
    `).run(
      parsed.data.displayName,
      parsed.data.displayName,
      passwordHash,
      parsed.data.accountType,
      parsed.data.note || null,
      parsed.data.accountType === "guest" ? 0 : 1
    );
    userId = Number(result.lastInsertRowid);
    if (parsed.data.accountType === "member") {
      db.prepare(`
        INSERT INTO weekly_scores (week_id, user_id, score)
        SELECT id, ?, 0 FROM weeks
        WHERE event_date >= COALESCE(
          (SELECT MAX(event_date) FROM weeks WHERE event_date <= ?),
          (SELECT MIN(event_date) FROM weeks)
        )
      `).run(userId, currentDate);
    }
  }).immediate();
  writeAuditLog(admin.id, parsed.data.accountType === "guest" ? "添加游客" : "添加组员", userId, {
    username: parsed.data.displayName,
    accountType: parsed.data.accountType
  });
  revalidatePath("/admin");
  revalidatePath("/scores");
  revalidatePath("/packages");
  revalidatePath("/home");
  revalidatePath("/reports");
  revalidatePath("/compare");
  return { success: `已添加${parsed.data.accountType === "guest" ? "游客" : "组员"} ${parsed.data.displayName}，初始密码已加密保存。` };
}

export async function renameAccountAction(formData: FormData) {
  const admin = await requireAdmin();
  const userId = Number(formData.get("userId"));
  const parsedName = z.string().trim().min(1).max(40).safeParse(formData.get("displayName"));
  if (!Number.isInteger(userId) || userId <= 0 || !parsedName.success) return;
  const db = getDb();
  const account = db.prepare("SELECT username, display_name AS displayName FROM users WHERE id = ? AND deleted_at IS NULL")
    .get(userId) as { username: string; displayName: string } | undefined;
  if (!account || account.displayName === parsedName.data) return;
  const duplicate = db.prepare("SELECT id FROM users WHERE username = ? COLLATE NOCASE AND id != ? AND deleted_at IS NULL")
    .get(parsedName.data, userId);
  if (duplicate) return;
  db.prepare(`
    UPDATE users SET username = ?, display_name = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND deleted_at IS NULL
  `).run(parsedName.data, parsedName.data, userId);
  writeAuditLog(admin.id, "修改账号名称", userId, {
    previousName: account.displayName,
    displayName: parsedName.data
  });
  for (const route of ["/admin", "/scores", "/packages", "/profile", "/home", "/reports", "/compare"]) {
    revalidatePath(route);
  }
}

export async function setAccountTypeAction(formData: FormData) {
  const admin = await requireAdmin();
  const userId = Number(formData.get("userId"));
  const parsedType = z.enum(["member", "guest"]).safeParse(formData.get("accountType"));
  if (!Number.isInteger(userId) || userId <= 0 || userId === admin.id || !parsedType.success) return;
  const db = getDb();
  const account = db.prepare("SELECT account_type AS accountType, role FROM users WHERE id = ? AND deleted_at IS NULL")
    .get(userId) as { accountType: "member" | "guest"; role: "admin" | "member" } | undefined;
  if (!account || account.role === "admin" || account.accountType === parsedType.data) return;
  db.transaction(() => {
    db.prepare(`
      UPDATE users SET account_type = ?,
        must_change_password = CASE WHEN ? = 'guest' THEN 0 ELSE 1 END,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND deleted_at IS NULL
    `).run(parsedType.data, parsedType.data, userId);
    if (parsedType.data === "member") {
      db.prepare(`
        INSERT OR IGNORE INTO weekly_scores (week_id, user_id, score)
        SELECT id, ?, 0 FROM weeks
        WHERE event_date >= COALESCE(
          (SELECT MAX(event_date) FROM weeks WHERE event_date <= ?),
          (SELECT MIN(event_date) FROM weeks)
        )
      `).run(userId, getShanghaiDate());
    }
  }).immediate();
  revokeUserSessions(userId);
  writeAuditLog(admin.id, parsedType.data === "guest" ? "设为游客" : "转为组员", userId, {
    previousType: account.accountType,
    accountType: parsedType.data
  });
  for (const route of ["/admin", "/scores", "/packages", "/profile", "/home", "/reports", "/compare"]) {
    revalidatePath(route);
  }
}

export async function resetPasswordAction(formData: FormData) {
  const admin = await requireAdmin();
  const userId = Number(formData.get("userId"));
  const parsedPassword = z.string().min(8).max(128).safeParse(formData.get("temporaryPassword"));
  if (!Number.isInteger(userId) || userId <= 0 || !parsedPassword.success) return;
  const account = getDb().prepare(`
    SELECT account_type AS accountType FROM users WHERE id = ? AND deleted_at IS NULL
  `).get(userId) as { accountType: "member" | "guest" } | undefined;
  if (!account) return;
  const passwordHash = await hashPassword(parsedPassword.data);
  getDb().prepare(`
    UPDATE users SET password_hash = ?, must_change_password = ?,
      updated_at = CURRENT_TIMESTAMP WHERE id = ? AND deleted_at IS NULL
  `).run(passwordHash, account.accountType === "guest" ? 0 : 1, userId);
  revokeUserSessions(userId);
  writeAuditLog(admin.id, "重置组员密码", userId);
  revalidatePath("/admin");
}

export async function toggleMemberAction(formData: FormData) {
  const admin = await requireAdmin();
  const userId = Number(formData.get("userId"));
  const activate = formData.get("activate") === "1";
  if (!Number.isInteger(userId) || userId <= 0 || userId === admin.id) return;
  const db = getDb();
  const target = db.prepare("SELECT role FROM users WHERE id = ? AND deleted_at IS NULL")
    .get(userId) as { role: "admin" | "member" } | undefined;
  if (!target || target.role === "admin") return;
  db.transaction(() => {
    db.prepare("UPDATE users SET is_active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND deleted_at IS NULL")
      .run(activate ? 1 : 0, userId);
    if (activate) {
      const today = getShanghaiDate();
      const account = db.prepare("SELECT account_type AS accountType FROM users WHERE id = ?")
        .get(userId) as { accountType: "member" | "guest" } | undefined;
      if (account?.accountType !== "member") return;
      db.prepare(`
        INSERT OR IGNORE INTO weekly_scores (week_id, user_id, score)
        SELECT id, ?, 0 FROM weeks
        WHERE event_date >= COALESCE(
          (SELECT MAX(event_date) FROM weeks WHERE event_date <= ?),
          (SELECT MIN(event_date) FROM weeks)
        )
      `).run(userId, today);
      const nextWeek = db.prepare(`
        SELECT id FROM weeks
        WHERE event_date > COALESCE(
          (SELECT MAX(event_date) FROM weeks WHERE event_date <= ?),
          ''
        )
        ORDER BY event_date ASC, id ASC
        LIMIT 1
      `).get(today) as { id: number } | undefined;
      if (nextWeek) {
        db.prepare(`
          UPDATE weekly_scores
          SET package_deductions = package_deductions +
            (SELECT package_deduction_pending FROM users WHERE id = ?),
            updated_at = CURRENT_TIMESTAMP
          WHERE week_id = ? AND user_id = ?
        `).run(userId, nextWeek.id, userId);
        db.prepare(`
          UPDATE users SET package_deduction_pending = 0, updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND package_deduction_pending > 0
        `).run(userId);
      }
    }
  }).immediate();
  if (!activate) revokeUserSessions(userId);
  writeAuditLog(admin.id, activate ? "恢复组员" : "停用组员", userId);
  revalidatePath("/admin");
  revalidatePath("/scores");
  revalidatePath("/packages");
  revalidatePath("/profile");
  revalidatePath("/home");
  revalidatePath("/reports");
  revalidatePath("/compare");
}

export async function deleteAccountAction(formData: FormData) {
  const admin = await requireAdmin();
  const userId = Number(formData.get("userId"));
  if (!Number.isInteger(userId) || userId <= 0 || userId === admin.id) return;

  const db = getDb();
  const account = db.prepare(`
    SELECT id, username, display_name AS displayName, avatar_url AS avatarUrl,
      role, account_type AS accountType
    FROM users WHERE id = ? AND deleted_at IS NULL
  `).get(userId) as {
    id: number;
    username: string;
    displayName: string;
    avatarUrl: string | null;
    role: "admin" | "member";
    accountType: "member" | "guest";
  } | undefined;
  if (!account || account.role === "admin") return;

  const retiredUsername = `__deleted_${userId}_${randomUUID().slice(0, 8)}`;
  const retiredPasswordHash = await hashPassword(randomUUID() + randomUUID());
  let deleted = false;
  db.transaction(() => {
    const current = db.prepare(`
      SELECT role FROM users WHERE id = ? AND deleted_at IS NULL
    `).get(userId) as { role: "admin" | "member" } | undefined;
    if (!current || current.role === "admin") return;
    const result = db.prepare(`
      UPDATE users SET username = ?, password_hash = ?, avatar_url = NULL,
        is_active = 0, must_change_password = 0, last_seen_at = NULL,
        package_deduction_pending = 0,
        deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND deleted_at IS NULL
    `).run(retiredUsername, retiredPasswordHash, userId);
    if (!result.changes) return;
    db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
    const attemptPrefix = `${normalizedMemberName(account.username)}|`;
    db.prepare("DELETE FROM login_attempts WHERE substr(username, 1, ?) = ?")
      .run(attemptPrefix.length, attemptPrefix);
    db.prepare(`
      INSERT INTO audit_logs (actor_user_id, action, target_user_id, details)
      VALUES (?, '删除账号', ?, ?)
    `).run(admin.id, userId, JSON.stringify({
      originalUsername: account.username,
      displayName: account.displayName,
      accountType: account.accountType
    }));
    deleted = true;
  }).immediate();
  if (!deleted) return;

  const avatarFilename = account.avatarUrl?.match(/^\/(?:api\/avatars|uploads)\/(\d+-[a-f0-9]{16}\.webp)$/)?.[1];
  if (avatarFilename) {
    await fs.unlink(path.join(uploadDirectory(), avatarFilename)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") console.error("Failed to remove deleted account avatar", error);
    });
  }
  for (const route of ["/admin", "/scores", "/packages", "/home", "/reports", "/compare"]) {
    revalidatePath(route);
  }
}

function refreshSettlement() {
  for (const route of ["/admin", "/scores", "/packages", "/home", "/reports", "/compare", "/profile"]) {
    revalidatePath(route);
  }
}

function failSettlement(error: unknown, fallback: string) {
  return { error: error instanceof SettlementError ? error.message : fallback };
}

async function backupSettlement(db: ReturnType<typeof getDb>, kind: "import" | "undo") {
  const directory = backupDirectory();
  await fs.mkdir(directory, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  await db.backup(path.join(directory, `naruto-fortress-before-${kind}-${stamp}-${randomUUID()}.db`));
  await pruneAutomaticBackups(directory);
}

export async function saveScoresAction(formData: FormData): Promise<SaveResult> {
  const admin = await requireAdmin();
  const weekId = Number(formData.get("weekId"));
  const requestId = formData.get("deductionRequestId");
  if (!Number.isSafeInteger(weekId) || weekId < 1 || !z.uuid().safeParse(requestId).success) {
    return { error: "提交信息不完整，请刷新后重试。" };
  }
  let result: SaveResult;
  try {
    result = editScores(getDb(), admin.id, weekId, String(requestId), formData);
  } catch (error) {
    return failSettlement(error, "未能保存，请刷新后核对最新数据。");
  }
  refreshSettlement();
  return result;
}

export type ImportState = AdminFormState & { preview?: ImportPreview };

export async function importScoresAction(_state: AdminFormState, formData: FormData): Promise<ImportState> {
  const admin = await requireAdmin();
  const weekId = Number(formData.get("weekId"));
  const file = formData.get("scoreFile");
  if (!Number.isSafeInteger(weekId) || weekId <= 0) return { error: "没有可导入的统计周。" };
  if (!(file instanceof File) || file.size === 0) return { error: "请选择积分表格。" };
  if (!file.name.toLowerCase().endsWith(".xlsx")) return { error: "请上传标准的 .xlsx 积分表。" };
  if (file.size > 1024 * 1024) return { error: "积分表不能超过 1MB。" };

  let workbook;
  try {
    workbook = await readExcelFile(Buffer.from(await file.arrayBuffer()));
  } catch {
    return { error: "积分表读取失败，请确认文件未损坏并使用标准模板。" };
  }
  const sheet = workbook.find((item) => item.sheet === "积分导入") || workbook[0];
  if (!sheet) return { error: "表格中没有可读取的工作表。" };
  if (sheet.data.length > 150) return { error: "表格行数过多，请使用标准模板。" };
  const headerIndex = sheet.data.findIndex((row) =>
    scoreHeaderNames.has(cellText(row[0])) && scoreHeaderValues.has(cellText(row[1]))
  );
  if (headerIndex < 0) return { error: "没有找到“成员、分数”表头，请使用标准模板。" };
  const imported: ImportRow[] = [];
  const seen = new Set<string>();
  for (let i = headerIndex + 1; i < sheet.data.length; i++) {
    const row = sheet.data[i];
    const name = cellText(row[0]);
    if (!name && row[1] == null) continue;
    if (!name || name.length > 40) return { error: `第 ${i + 1} 行的组员名称为空或过长。` };
    const key = normalizedMemberName(name);
    if (seen.has(key)) return { error: `第 ${i + 1} 行组员“${name}”重复出现。` };
    seen.add(key);
    const score = parseScore(row[1]);
    if (score === null) return { error: `第 ${i + 1} 行“${name}”：分数须为 0–99999 的整数，零分请填 0，不能留空。` };
    imported.push({ name, score });
  }
  if (!imported.length) return { error: "表格中没有成员数据。" };

  const db = getDb();
  let count;
  try {
    const preview = previewImport(db, weekId, imported);
    const fingerprint = formData.get("approvedPreview");
    if (!fingerprint) return { preview };
    if (preview.fingerprint !== fingerprint) return { error: "预览已失效，数据或文件有变，请重新核对。" };
    if (!preview.changed) return { error: "积分没有变化，无需重复导入。" };
    if ((preview.week.status === "published" || preview.before > 0) && formData.get("confirmOverwrite") !== "yes") {
      return { error: "请先明确确认覆盖该周原有战绩。" };
    }
    await backupSettlement(db, "import");
    // Another tab can modify the roster or lock a week during the async backup.
    count = commitImport(db, weekId, imported, fingerprint, admin.id, file.name.slice(0, 160));
  } catch (error) {
    return failSettlement(error, "无法安全备份或导入，未覆盖本周战绩。");
  }
  refreshSettlement();
  return { success: `已导入 ${count.week.eventDate}，更新 ${count.changed} 人，总分 ${count.before} → ${count.after}。${count.week.status === "draft" ? "当前仍为草稿，核对后再发布。" : "已刷新未冻结的发包安排。"}` };
}

export async function undoImportAction(_state: AdminFormState, formData: FormData): Promise<AdminFormState> {
  const admin = await requireAdmin();
  const weekId = Number(formData.get("weekId"));
  const batchId = Number(formData.get("batchId"));
  if (![weekId, batchId].every(id => Number.isSafeInteger(id) && id > 0) || formData.get("confirmUndo") !== "yes") {
    return { error: "请核对周次和导入批次后再撤回。" };
  }
  const db = getDb();
  let count;
  try {
    undoableImport(db, weekId, batchId);
    await backupSettlement(db, "undo");
    count = undoImport(db, weekId, batchId, admin.id);
  } catch (error) {
    return failSettlement(error, "无法安全完成备份或撤回，本次未修改分数。");
  }
  refreshSettlement();
  return { success: `已撤回批次 #${batchId}，恢复 ${count} 人的分数，未改动扣包和已发名单。` };
}

const weekSchema = z.object({
  title: z.string().trim().min(1).max(50),
  eventDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
});

export async function createWeekAction(_state: AdminFormState, formData: FormData): Promise<AdminFormState> {
  const admin = await requireAdmin();
  const parsed = weekSchema.safeParse({ title: formData.get("title"), eventDate: formData.get("eventDate") });
  if (!parsed.success) return { error: "请填写有效的周次名称和日期。" };
  const [year, month, day] = parsed.data.eventDate.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCDay() !== 6 || date.toISOString().slice(0, 10) !== parsed.data.eventDate) {
    return { error: "发包周期必须从周六开始，请重新选择日期。" };
  }
  const db = getDb();
  let weekId = 0;
  let creationError = "";
  db.transaction(() => {
    if (db.prepare("SELECT id FROM weeks WHERE event_date = ?").get(parsed.data.eventDate)) {
      creationError = "这个日期已经存在统计周。";
      return;
    }
    const latestWeek = db.prepare(`
      SELECT event_date AS eventDate FROM weeks
      ORDER BY event_date DESC, id DESC
      LIMIT 1
    `).get() as { eventDate: string } | undefined;
    if (latestWeek && parsed.data.eventDate <= latestWeek.eventDate) {
      creationError = `新统计周必须晚于现有最后一周（${latestWeek.eventDate}），这样待扣次数才能准确顺延。`;
      return;
    }

    const result = db.prepare("INSERT INTO weeks (title, event_date, status) VALUES (?, ?, 'draft')")
      .run(parsed.data.title, parsed.data.eventDate);
    weekId = Number(result.lastInsertRowid);
    db.prepare(`
      INSERT INTO weekly_scores (week_id, user_id, score, package_deductions)
      SELECT ?, id, 0, package_deduction_pending FROM users
      WHERE is_active = 1 AND account_type = 'member' AND deleted_at IS NULL
    `).run(weekId);
    db.prepare(`
      UPDATE users SET package_deduction_pending = 0, updated_at = CURRENT_TIMESTAMP
      WHERE is_active = 1 AND account_type = 'member' AND deleted_at IS NULL AND package_deduction_pending > 0
    `).run();
  }).immediate();
  if (creationError) return { error: creationError };
  writeAuditLog(admin.id, "创建统计周", undefined, { weekId, ...parsed.data });
  revalidatePath("/scores");
  revalidatePath("/packages");
  revalidatePath("/home");
  revalidatePath("/reports");
  revalidatePath("/compare");
  revalidatePath("/admin");
  return { success: "新一周已经创建。", createdWeekId: weekId };
}

export async function renameWeekAction(formData: FormData) {
  const admin = await requireAdmin();
  const weekId = Number(formData.get("weekId"));
  const parsedTitle = z.string().trim().min(1).max(50).safeParse(formData.get("title"));
  if (!Number.isInteger(weekId) || weekId <= 0 || !parsedTitle.success) return;

  const db = getDb();
  const week = db.prepare("SELECT title FROM weeks WHERE id = ?").get(weekId) as { title: string } | undefined;
  if (!week || week.title === parsedTitle.data) return;

  db.prepare("UPDATE weeks SET title = ? WHERE id = ?").run(parsedTitle.data, weekId);
  writeAuditLog(admin.id, "重命名统计周", undefined, {
    weekId,
    previousTitle: week.title,
    title: parsedTitle.data
  });
  revalidatePath("/scores");
  revalidatePath("/packages");
  revalidatePath("/profile");
  revalidatePath("/home");
  revalidatePath("/reports");
  revalidatePath("/compare");
  revalidatePath("/admin");
}

export async function setWeekStatusAction(formData: FormData) {
  const admin = await requireAdmin();
  const weekId = Number(formData.get("weekId"));
  const parsedStatus = z.enum(["draft", "published", "locked"]).safeParse(formData.get("status"));
  if (!Number.isInteger(weekId) || weekId <= 0 || !parsedStatus.success) return;
  const db = getDb();
  const week = db.prepare("SELECT status FROM weeks WHERE id = ?").get(weekId) as { status: string } | undefined;
  if (!week || week.status !== formData.get("expectedStatus")) return;
  const target = week.status === "published" ? "locked" : "published";
  if (parsedStatus.data !== target) return;
  if (!db.prepare("UPDATE weeks SET status = ? WHERE id = ? AND status = ?").run(target, weekId, week.status).changes) return;
  writeAuditLog(admin.id, "修改统计周状态", undefined, { weekId, previousStatus: week.status, status: parsedStatus.data });
  for (const path of ["/scores", "/packages", "/reports", "/home", "/profile", "/compare", "/admin"]) revalidatePath(path);
}

export async function deleteWeekAction(formData: FormData) {
  const admin = await requireAdmin();
  const weekId = Number(formData.get("weekId"));
  if (!Number.isInteger(weekId) || weekId <= 0) return;

  const db = getDb();
  const week = db.prepare("SELECT id, title, event_date AS eventDate FROM weeks WHERE id = ? AND status != 'locked'")
    .get(weekId) as { id: number; title: string; eventDate: string } | undefined;
  if (!week) return;
  if (week.eventDate <= getShanghaiDate()) return;

  const backupDir = backupDirectory();
  await fs.mkdir(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  await db.backup(path.join(backupDir, `naruto-fortress-before-delete-week-${week.id}-${stamp}.db`));
  await pruneAutomaticBackups(backupDir);

  let transferredDeductions = 0;
  let deleted = false;
  db.transaction(() => {
    const lockedWeek = db.prepare("SELECT id, title, event_date AS eventDate FROM weeks WHERE id = ? AND status != 'locked'")
      .get(weekId) as { id: number; title: string; eventDate: string } | undefined;
    if (!lockedWeek) return;
    if (lockedWeek.eventDate <= getShanghaiDate()) return;

    if (lockedWeek.eventDate > getShanghaiDate()) {
      const deductions = db.prepare(`
        SELECT ws.user_id AS userId, ws.package_deductions AS amount
        FROM weekly_scores ws
        JOIN users u ON u.id = ws.user_id
        WHERE ws.week_id = ? AND ws.package_deductions > 0
          AND u.deleted_at IS NULL AND u.is_active = 1 AND u.account_type = 'member'
      `).all(lockedWeek.id) as Array<{ userId: number; amount: number }>;
      const nextWeek = db.prepare(`
        SELECT id FROM weeks
        WHERE event_date > ? AND id != ? AND status != 'locked'
        ORDER BY event_date ASC, id ASC
        LIMIT 1
      `).get(lockedWeek.eventDate, lockedWeek.id) as { id: number } | undefined;
      const addScheduled = db.prepare(`
        INSERT INTO weekly_scores (week_id, user_id, score, package_deductions)
        VALUES (?, ?, 0, ?)
        ON CONFLICT(week_id, user_id) DO UPDATE SET
          package_deductions = weekly_scores.package_deductions + excluded.package_deductions,
          updated_at = CURRENT_TIMESTAMP
      `);
      const addPending = db.prepare(`
        UPDATE users SET package_deduction_pending = package_deduction_pending + ?,
          updated_at = CURRENT_TIMESTAMP WHERE id = ?
      `);
      for (const deduction of deductions) {
        if (nextWeek) addScheduled.run(nextWeek.id, deduction.userId, deduction.amount);
        else addPending.run(deduction.amount, deduction.userId);
        transferredDeductions += deduction.amount;
      }
      if (nextWeek) {
        db.prepare("UPDATE package_deduction_events SET effective_week_id = ? WHERE effective_week_id = ?")
          .run(nextWeek.id, lockedWeek.id);
      }
    }
    db.prepare("DELETE FROM weeks WHERE id = ?").run(lockedWeek.id);
    deleted = true;
  }).immediate();
  if (!deleted) return;
  writeAuditLog(admin.id, "删除统计周", undefined, {
    weekId: week.id,
    title: week.title,
    eventDate: week.eventDate,
    transferredDeductions
  });
  revalidatePath("/scores");
  revalidatePath("/packages");
  revalidatePath("/profile");
  revalidatePath("/home");
  revalidatePath("/reports");
  revalidatePath("/compare");
  revalidatePath("/admin");
}
