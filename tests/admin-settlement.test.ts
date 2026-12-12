import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import readExcelFile from "read-excel-file/node";
import { createWeekAction, importScoresAction, saveScoresAction, undoImportAction } from "@/app/admin/actions";
import { recentImports } from "@/lib/admin-settlement";
import { requireAdmin } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getWeekById } from "@/lib/data";
import { confirmPackageDay } from "@/lib/package-delivery";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("read-excel-file/node", () => ({ default: vi.fn() }));
vi.mock("@/lib/auth", async importActual => ({
  ...await importActual<typeof import("@/lib/auth")>(),
  requireAdmin: vi.fn()
}));

let db: ReturnType<typeof getDb>;
let adminId: number;
let ids: number[];
let weekId: number;
const scores = () => db.prepare("SELECT score FROM weekly_scores WHERE week_id = ? ORDER BY user_id").pluck().all(weekId);
const batches = () => recentImports(db, getWeekById(weekId)!);

function manual() {
  const form = new FormData();
  form.set("weekId", String(weekId));
  form.set("weekStatus", "published");
  form.set("deductionRequestId", randomUUID());
  return form;
}

function edit(form: FormData, i: number, score: string, original = "168") {
  form.set(`score_${ids[i]}`, score);
  form.set(`original_${ids[i]}`, original);
}

function adjust(form: FormData, i: number, amount: number, total = 0) {
  form.set(`deduction_add_${ids[i]}`, String(amount));
  form.set(`total_${ids[i]}`, String(total));
}

function workbook(first: number | string | null = 142) {
  vi.mocked(readExcelFile).mockResolvedValue([{
    sheet: "积分导入", data: [["成员", "分数"], ["甲", first], ["乙", 0], ["丙", 168]]
  }]);
  const data = new FormData();
  data.set("weekId", String(weekId));
  data.set("scoreFile", new File(["sample workbook"], "积分.xlsx"));
  return data;
}

async function preview() {
  const form = workbook();
  const result = await importScoresAction({}, form);
  expect(result.preview).toMatchObject({ changed: 2, before: 504, after: 310 });
  expect(scores()).toEqual([168, 168, 168]);
  expect(db.backup).not.toHaveBeenCalled();
  form.set("approvedPreview", result.preview!.fingerprint);
  return form;
}

async function confirm() {
  const form = await preview();
  form.set("confirmOverwrite", "yes");
  expect(await importScoresAction({}, form)).toHaveProperty("success");
  expect(scores()).toEqual([142, 0, 168]);
  expect(batches()[0]).toMatchObject({ eligible: true, before: 504, after: 310 });
  const undo = new FormData();
  undo.set("weekId", String(weekId));
  undo.set("batchId", String(batches()[0].id));
  undo.set("confirmUndo", "yes");
  return undo;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-03T04:00:00.000Z"));
  vi.clearAllMocks();
  db = getDb();
  db.exec("BEGIN IMMEDIATE");
  adminId = Number(db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").pluck().get());
  vi.mocked(requireAdmin).mockResolvedValue({
    id: adminId, username: "test-admin", displayName: "管理员", avatarUrl: null,
    role: "admin", accountType: "member", note: null, mustChangePassword: false, lastSeenAt: null
  });
  vi.stubEnv("BACKUP_DIR", path.join(path.dirname(process.env.DATABASE_PATH!), "test-settlement"));
  vi.spyOn(db, "backup").mockResolvedValue({ totalPages: 0, remainingPages: 0 });
  weekId = Number(db.prepare("INSERT INTO weeks (title, event_date, status) VALUES ('测试周','2026-10-03','published')").run().lastInsertRowid);
  ids = ["甲", "乙", "丙"].map(name => {
    const id = Number(db.prepare("INSERT INTO users (username, display_name, password_hash) VALUES (?, ?, 'stub')").run(name, name).lastInsertRowid);
    db.prepare("INSERT INTO weekly_scores (week_id, user_id, score) VALUES (?, ?, 168)").run(weekId, id);
    return id;
  });
});

afterEach(() => {
  if (db?.inTransaction) db.exec("ROLLBACK");
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("结算工作区", () => {
  it("建周返回新草稿 ID，不把新周设为组员可见", async () => {
    const data = new FormData();
    data.set("title", "下一周");
    data.set("eventDate", "2026-10-10");
    const result = await createWeekAction({}, data);
    expect(getWeekById(result.createdWeekId!)).toMatchObject({ status: "draft", eventDate: "2026-10-10" });
  });

  it("旧页只调整扣包时，不会把其他人的新分数覆盖成旧值", async () => {
    const earlier = manual();
    adjust(earlier, 2, 1);
    edit(earlier, 0, "168"); // unchanged even if an older client posts it
    const other = manual();
    edit(other, 0, "199");
    expect(await saveScoresAction(other)).toHaveProperty("success");
    expect(await saveScoresAction(earlier)).toMatchObject({ adjustments: [{ applied: 1 }] });
    expect(scores()).toEqual([199, 168, 168]);
  });

  it("原值不一致时整批回滚，并返回冲突前后的值", async () => {
    const form = manual();
    adjust(form, 2, 1);
    edit(form, 0, "143");
    edit(form, 1, "120", "80");
    expect((await saveScoresAction(form)).error).toContain("80 变为 168");
    expect(scores()).toEqual([168, 168, 168]);
    expect(db.prepare("SELECT COUNT(*) FROM package_plan_checkpoints WHERE week_id = ?").pluck().get(weekId)).toBe(0);
  });

  it("没有可减余额时不产生冻结记录，部分减免返回实际减少次数", async () => {
    const empty = manual();
    adjust(empty, 2, -3);
    expect(await saveScoresAction(empty)).toMatchObject({ adjustments: [{ requested: -3, applied: 0 }] });
    expect(db.prepare("SELECT COUNT(*) FROM package_plan_checkpoints WHERE week_id = ?").pluck().get(weekId)).toBe(0);
    const add = manual();
    adjust(add, 2, 1);
    await saveScoresAction(add);
    const remove = manual();
    adjust(remove, 2, -3, 1);
    expect(await saveScoresAction(remove)).toMatchObject({ adjustments: [{ requested: -3, applied: -1, total: 0 }] });
  });

  it.each(["", "  ", "-1", "1.5", "100000", "not-a-number"])("手动与导入都拒绝非法分数 %s", async value => {
    const form = manual();
    edit(form, 0, value);
    expect(await saveScoresAction(form)).toHaveProperty("error");
    expect((await importScoresAction({}, workbook(value))).error).toContain("第 2 行");
    expect(scores()).toEqual([168, 168, 168]);
  });

  it("Excel 空白单元格不是 0，手动明确填写 0 可保存", async () => {
    expect((await importScoresAction({}, workbook(null))).error).toContain("不能留空");
    const form = manual();
    edit(form, 0, "0");
    expect(await saveScoresAction(form)).toHaveProperty("success");
    expect(scores()).toEqual([0, 168, 168]);
  });

  it("覆盖已发布周必须额外确认，修改文件或预览后改分均阻止写入", async () => {
    const form = await preview();
    expect((await importScoresAction({}, form)).error).toContain("确认覆盖");
    form.set("confirmOverwrite", "yes");
    workbook(90);
    expect((await importScoresAction({}, form)).error).toContain("预览已失效");
    workbook();
    db.prepare("UPDATE weekly_scores SET score = 200 WHERE week_id = ? AND user_id = ?").run(weekId, ids[0]);
    expect((await importScoresAction({}, form)).error).toContain("预览已失效");
    expect(scores()).toEqual([200, 168, 168]);
  });

  it("异步备份期间加锁也不能覆盖", async () => {
    const form = await preview();
    form.set("confirmOverwrite", "yes");
    vi.mocked(db.backup).mockImplementationOnce(async () => {
      db.prepare("UPDATE weeks SET status = 'locked' WHERE id = ?").run(weekId);
      return { totalPages: 1, remainingPages: 0 };
    });
    expect((await importScoresAction({}, form)).error).toContain("锁定");
    expect(scores()).toEqual([168, 168, 168]);
  });

  it("导入按原批次回退改分，保留原有已发快照并禁止重复撤回", async () => {
    confirmPackageDay(db, { weekId, dayIndex: 0, source: "manual", markedBy: adminId });
    const frozen = () => db.prepare("SELECT * FROM package_assignments WHERE week_id = ? ORDER BY position").all(weekId);
    const before = frozen();
    expect(before.length).toBeGreaterThan(0);
    const form = await confirm();
    expect(await undoImportAction({}, form)).toHaveProperty("success");
    expect(scores()).toEqual([168, 168, 168]);
    expect(frozen()).toEqual(before);
    expect((await undoImportAction({}, form)).error).toBeTruthy();
    expect(batches()[0].eligible).toBe(false);
    expect(db.backup).toHaveBeenCalledTimes(2);
  });

  it.each(["改分", "确认发包", "锁定"])("导入后发生%s时禁止撤回", async action => {
    const form = await confirm();
    if (action === "改分") db.prepare("UPDATE weekly_scores SET score = 190 WHERE week_id = ? AND user_id = ?").run(weekId, ids[2]);
    if (action === "确认发包") confirmPackageDay(db, { weekId, dayIndex: 0, source: "manual", markedBy: adminId });
    if (action === "锁定") db.prepare("UPDATE weeks SET status = 'locked' WHERE id = ?").run(weekId);
    const before = scores();
    expect(await undoImportAction({}, form)).toHaveProperty("error");
    expect(scores()).toEqual(before);
  });
});
