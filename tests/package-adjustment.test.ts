import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { revalidatePath } from "next/cache";
import readExcelFile from "read-excel-file/node";
import { createWeekAction, importScoresAction, saveScoresAction } from "@/app/admin/actions";
import { requireAdmin } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { confirmPackageDay } from "@/lib/package-delivery";
import { rolloverExpiredPackageDeductions } from "@/lib/package-ledger";
import { readPackageSchedule } from "@/lib/package-schedule";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("read-excel-file/node", () => ({ default: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  requireAdmin: vi.fn(),
  writeAuditLog: vi.fn(),
  revokeUserSessions: vi.fn()
}));

let db: ReturnType<typeof getDb>;
let adminId: number;
let members: Array<{ id: number; name: string; score: number }>;

function createWeek(eventDate = "2026-10-03", status = "published") {
  const id = Number(db.prepare("INSERT INTO weeks (title, event_date, status) VALUES (?, ?, ?)")
    .run("明日起调整测试周", eventDate, status).lastInsertRowid);
  const insert = db.prepare("INSERT INTO weekly_scores (week_id, user_id, score) VALUES (?, ?, ?)");
  for (const member of members) insert.run(id, member.id, member.score);
  return id;
}

function schedule(weekId: number) {
  const week = db.prepare("SELECT event_date AS eventDate FROM weeks WHERE id = ?")
    .get(weekId) as { eventDate: string };
  return readPackageSchedule(db, weekId, week.eventDate);
}

function dayFacts(weekId: number) {
  return schedule(weekId).days.map((day) => day.assignments.map((assignment) => [
    assignment.position, assignment.member.userId, assignment.round,
    assignment.member.score, assignment.member.rank
  ]));
}

function namesOn(weekId: number, dayIndex: number) {
  return schedule(weekId).days[dayIndex].assignments.map((assignment) =>
    `${assignment.member.displayName}:${assignment.round}`
  );
}

function adjustmentForm(weekId: number, userId: number, amount: number, requestId = randomUUID()) {
  const form = new FormData();
  form.set("weekId", String(weekId));
  form.set("deductionRequestId", requestId);
  form.set("weekStatus", String(db.prepare("SELECT status FROM weeks WHERE id = ?").pluck().get(weekId)));
  const row = db.prepare("SELECT ws.score, u.package_deduction_total AS total FROM weekly_scores ws JOIN users u ON u.id = ws.user_id WHERE ws.week_id = ? AND u.id = ?")
    .get(weekId, userId) as { score: number; total: number };
  form.set(`original_${userId}`, String(row.score));
  form.set(`total_${userId}`, String(row.total));
  form.set(`deduction_add_${userId}`, String(amount));
  return form;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-03T04:00:00.000Z"));
  vi.clearAllMocks();
  db = getDb();
  db.exec("BEGIN IMMEDIATE");
  adminId = (db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get() as { id: number }).id;
  db.prepare("UPDATE users SET is_active = 0").run();
  members = ["A", "B", "C", "D", "E", "F"].map((name, index) => ({
    id: Number(db.prepare(`
      INSERT INTO users (username, display_name, password_hash, roster_order, is_active)
      VALUES (?, ?, 'test-placeholder', ?, 1)
    `).run(`adjustment-${name}`, name, index + 1).lastInsertRowid),
    name,
    score: 120 - index * 10
  }));
  vi.mocked(requireAdmin).mockResolvedValue({
    id: adminId, username: "test-admin", displayName: "管理员", avatarUrl: null,
    role: "admin", accountType: "member", note: null, mustChangePassword: false, lastSeenAt: null
  });
  vi.stubEnv("BACKUP_DIR", path.join(path.dirname(process.env.DATABASE_PATH!), "adjustment-backups"));
  vi.spyOn(db, "backup").mockResolvedValue({ totalPages: 0, remainingPages: 0 });
});

afterEach(() => {
  if (db?.inTransaction) db.exec("ROLLBACK");
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("扣包调整从北京时间明天生效", () => {
  it("新建草稿、导入积分后加扣包，立即重排所选周明天，今天名单与未发状态不变", async () => {
    const createForm = new FormData();
    createForm.set("title", "刚创建并导入的统计周");
    createForm.set("eventDate", "2026-10-03");
    expect(await createWeekAction({}, createForm)).toHaveProperty("success");
    const weekId = (db.prepare("SELECT id FROM weeks WHERE event_date = '2026-10-03'").get() as { id: number }).id;
    vi.mocked(readExcelFile).mockResolvedValue([{
      sheet: "积分导入", data: [["成员", "分数"], ...members.map((member) => [member.name, member.score])]
    }]);
    const importForm = new FormData();
    importForm.set("weekId", String(weekId));
    importForm.set("scoreFile", new File(["mock workbook"], "scores.xlsx"));
    const preview = await importScoresAction({}, importForm);
    expect(preview.preview?.changed).toBe(members.length);
    importForm.set("approvedPreview", preview.preview!.fingerprint);
    expect(await importScoresAction({}, importForm)).toHaveProperty("success");
    const nextWeekId = createWeek("2026-10-10", "draft");
    const nextBefore = dayFacts(nextWeekId);
    const todayBefore = dayFacts(weekId)[0];
    expect(namesOn(weekId, 1)).toEqual(["F:1", "A:2", "B:2", "C:2", "D:2"]);

    await saveScoresAction(adjustmentForm(weekId, members[0].id, 1));

    expect(dayFacts(weekId)[0]).toEqual(todayBefore);
    expect(namesOn(weekId, 1)).toEqual(["F:1", "B:2", "C:2", "D:2", "E:2"]);
    expect(dayFacts(nextWeekId)).toEqual(nextBefore);
    expect(db.prepare("SELECT COUNT(*) AS count FROM package_day_statuses WHERE week_id = ?").get(weekId))
      .toEqual({ count: 0 });
    expect(vi.mocked(revalidatePath).mock.calls.map(([route]) => route)).toEqual(expect.arrayContaining([
      "/packages", "/home", "/scores", "/admin", "/profile"
    ]));
  });

  it("重复提交不会重复加扣，新的-1立即恢复明日起安排，再重复-1也不重复撤销", async () => {
    const weekId = createWeek();
    const before = dayFacts(weekId);
    const revision = () => Number((db.prepare("SELECT value FROM app_settings WHERE key = 'package_plan_revision'")
      .get() as { value: string } | undefined)?.value || 0);
    const initialRevision = revision();
    const add = adjustmentForm(weekId, members[0].id, 1);
    await saveScoresAction(add);
    const addedRevision = revision();
    expect(addedRevision).toBe(initialRevision + 1);
    const once = dayFacts(weekId);
    expect(once[1]).not.toEqual(before[1]);
    await saveScoresAction(add);
    expect(revision()).toBe(addedRevision);
    expect(dayFacts(weekId)).toEqual(once);
    expect(db.prepare("SELECT package_deduction_total AS total FROM users WHERE id = ?").get(members[0].id))
      .toEqual({ total: 1 });

    const remove = adjustmentForm(weekId, members[0].id, -1);
    await saveScoresAction(remove);
    const removedRevision = revision();
    expect(removedRevision).toBe(addedRevision + 1);
    expect(dayFacts(weekId)).toEqual(before);
    await saveScoresAction(remove);
    expect(revision()).toBe(removedRevision);
    expect(dayFacts(weekId)).toEqual(before);
    expect(db.prepare("SELECT package_deduction_total AS total FROM users WHERE id = ?").get(members[0].id))
      .toEqual({ total: 0 });
  });

  it("今天已有扣包但未确认时，新增扣包不会重扣今天消耗的次数", async () => {
    const weekId = createWeek();
    db.prepare("UPDATE weekly_scores SET score = 0 WHERE week_id = ? AND user_id NOT IN (?, ?)")
      .run(weekId, members[0].id, members[1].id);
    db.prepare("UPDATE weekly_scores SET package_deductions = 1 WHERE week_id = ? AND user_id = ?")
      .run(weekId, members[0].id);
    db.prepare("UPDATE users SET package_deduction_total = 1 WHERE id = ?").run(members[0].id);
    expect(namesOn(weekId, 0)).toEqual(["A:1", "B:1", "B:2", "A:3", "B:3"]);

    await saveScoresAction(adjustmentForm(weekId, members[0].id, 1));

    expect(namesOn(weekId, 0)).toEqual(["A:1", "B:1", "B:2", "A:3", "B:3"]);
    expect(namesOn(weekId, 1)).toEqual(["B:4", "A:5", "B:5", "A:6", "B:6"]);
    const beforeConfirm = dayFacts(weekId);
    expect(confirmPackageDay(db, { weekId, dayIndex: 0, source: "manual", markedBy: adminId })).toBe(true);
    expect(dayFacts(weekId)).toEqual(beforeConfirm);
  });

  it("北京时间已过午夜，保留昨天已发和今天未发，从新一天的明天才调整", async () => {
    const weekId = createWeek();
    confirmPackageDay(db, { weekId, dayIndex: 0, source: "manual", markedBy: adminId });
    const frozen = db.prepare("SELECT * FROM package_assignments WHERE week_id = ? ORDER BY day_index, position").all(weekId);
    const before = dayFacts(weekId);
    vi.setSystemTime(new Date("2026-10-03T16:00:00.000Z"));

    await saveScoresAction(adjustmentForm(weekId, members[0].id, 1));

    expect(dayFacts(weekId).slice(0, 2)).toEqual(before.slice(0, 2));
    expect(dayFacts(weekId).slice(2)).not.toEqual(before.slice(2));
    expect(db.prepare("SELECT * FROM package_assignments WHERE week_id = ? ORDER BY day_index, position").all(weekId)).toEqual(frozen);
  });

  it("40分只有第一轮资格，即使加扣也保留首轮，扣包不假装已经执行", async () => {
    const weekId = createWeek();
    db.prepare("UPDATE weekly_scores SET score = 40 WHERE week_id = ? AND user_id = ?").run(weekId, members[5].id);
    const before = dayFacts(weekId);

    await saveScoresAction(adjustmentForm(weekId, members[5].id, 99));

    expect(dayFacts(weekId)).toEqual(before);
    expect(namesOn(weekId, 1)[0]).toBe("F:1");
    expect(schedule(weekId).deductionSkips.filter((skip) => skip.userId === members[5].id)).toEqual([]);
  });

  it("今天原本是空名单，调整扣包同时补录积分也不能把人塞回今天", async () => {
    const weekId = createWeek();
    db.prepare("UPDATE weekly_scores SET score = 0 WHERE week_id = ?").run(weekId);
    expect(namesOn(weekId, 0)).toEqual([]);
    const form = adjustmentForm(weekId, members[0].id, 1);
    form.set(`score_${members[0].id}`, "120");

    await saveScoresAction(form);

    expect(namesOn(weekId, 0)).toEqual([]);
    expect(namesOn(weekId, 1)).toEqual(["A:1", "A:3", "A:4", "A:5", "A:6"]);
    confirmPackageDay(db, { weekId, dayIndex: 0, source: "manual", markedBy: adminId });
    expect(namesOn(weekId, 0)).toEqual([]);
  });

  it("今天已排到第三轮，零分成员补分并加扣后仍先获得明天免扣的首轮包", async () => {
    const weekId = createWeek();
    db.prepare("UPDATE weekly_scores SET score = 0 WHERE week_id = ? AND user_id NOT IN (?, ?)")
      .run(weekId, members[0].id, members[1].id);
    const todayBefore = dayFacts(weekId)[0];
    expect(namesOn(weekId, 0)).toEqual(["A:1", "B:1", "A:2", "B:2", "A:3"]);
    const form = adjustmentForm(weekId, members[2].id, 1);
    form.set(`score_${members[2].id}`, "110");

    await saveScoresAction(form);

    expect(dayFacts(weekId)[0]).toEqual(todayBefore);
    expect(namesOn(weekId, 1)).toEqual(["C:1", "B:3", "A:4", "B:4", "C:4"]);
    const memberAssignments = schedule(weekId).assignments.filter((assignment) => assignment.member.userId === members[2].id);
    expect(memberAssignments[0]).toMatchObject({ dayIndex: 1, round: 1 });
    const skips = schedule(weekId).deductionSkips.filter((skip) => skip.userId === members[2].id);
    expect(skips).toHaveLength(1);
    expect(skips[0].round).toBeGreaterThanOrEqual(2);
  });

  it("提前选择未来草稿周，扣包作用于该周首个可扣位置，不推给更后一周", async () => {
    const weekId = createWeek("2026-10-10", "draft");
    const nextWeekId = createWeek("2026-10-17", "draft");
    const nextBefore = dayFacts(nextWeekId);

    await saveScoresAction(adjustmentForm(weekId, members[0].id, 1));

    expect(namesOn(weekId, 0)).toEqual(["A:1", "B:1", "C:1", "D:1", "E:1"]);
    expect(namesOn(weekId, 1)).toEqual(["F:1", "B:2", "C:2", "D:2", "E:2"]);
    expect(dayFacts(nextWeekId)).toEqual(nextBefore);
  });

  it("跨期周六旧周期没有明天时，调整进入新周期且两个周期今天名单均不动", async () => {
    const oldWeekId = createWeek("2026-09-26");
    const newWeekId = createWeek("2026-10-03");
    const oldBefore = dayFacts(oldWeekId);
    const newBefore = dayFacts(newWeekId);

    await saveScoresAction(adjustmentForm(oldWeekId, members[0].id, 1));

    expect(dayFacts(oldWeekId)).toEqual(oldBefore);
    expect(dayFacts(newWeekId)[0]).toEqual(newBefore[0]);
    expect(namesOn(newWeekId, 1)).toEqual(["F:1", "B:2", "C:2", "D:2", "E:2"]);
  });

  it("期末没有下一周期时保留待扣余额，新建周自动带入且不重复累计", async () => {
    const oldWeekId = createWeek("2026-09-26");
    const before = dayFacts(oldWeekId);
    const mixedForm = adjustmentForm(oldWeekId, members[0].id, 1);
    mixedForm.set(`score_${members[0].id}`, "0");
    await saveScoresAction(mixedForm);
    expect(dayFacts(oldWeekId)).toEqual(before);
    expect(db.prepare("SELECT package_deduction_total AS total, package_deduction_pending AS pending FROM users WHERE id = ?")
      .get(members[0].id)).toEqual({ total: 1, pending: 1 });

    const form = new FormData();
    form.set("title", "承接待扣次数的下一周");
    form.set("eventDate", "2026-10-10");
    expect(await createWeekAction({}, form)).toHaveProperty("success");
    const newWeekId = (db.prepare("SELECT id FROM weeks WHERE event_date = '2026-10-10'").get() as { id: number }).id;
    for (const member of members) {
      db.prepare("UPDATE weekly_scores SET score = ? WHERE week_id = ? AND user_id = ?")
        .run(member.score, newWeekId, member.id);
    }

    expect(db.prepare("SELECT package_deduction_total AS total, package_deduction_pending AS pending FROM users WHERE id = ?")
      .get(members[0].id)).toEqual({ total: 1, pending: 0 });
    expect(namesOn(newWeekId, 1)).toEqual(["F:1", "B:2", "C:2", "D:2", "E:2"]);
    expect(schedule(newWeekId).deductionSkips.filter((skip) => skip.userId === members[0].id)).toHaveLength(1);
    expect(await createWeekAction({}, form)).toHaveProperty("error");
    expect(schedule(newWeekId).deductionSkips.filter((skip) => skip.userId === members[0].id)).toHaveLength(1);
  });

  it("期末下一周期已经锁定时不修改锁定数据，新增扣包保留待分配", async () => {
    const oldWeekId = createWeek("2026-09-26");
    const lockedWeekId = createWeek("2026-10-03", "locked");
    const oldBefore = dayFacts(oldWeekId);
    const lockedBefore = dayFacts(lockedWeekId);
    const lockedScores = db.prepare("SELECT * FROM weekly_scores WHERE week_id = ? ORDER BY user_id").all(lockedWeekId);

    await saveScoresAction(adjustmentForm(oldWeekId, members[0].id, 1));

    expect(dayFacts(oldWeekId)).toEqual(oldBefore);
    expect(dayFacts(lockedWeekId)).toEqual(lockedBefore);
    expect(db.prepare("SELECT * FROM weekly_scores WHERE week_id = ? ORDER BY user_id").all(lockedWeekId))
      .toEqual(lockedScores);
    expect(db.prepare("SELECT package_deduction_total AS total, package_deduction_pending AS pending FROM users WHERE id = ?")
      .get(members[0].id)).toEqual({ total: 1, pending: 1 });
  });

  it("旧规则提前存在未来周的未执行扣包，本次调整一并带回本周明日起执行", async () => {
    const weekId = createWeek();
    const futureWeekId = createWeek("2026-10-10", "draft");
    db.prepare("UPDATE weekly_scores SET package_deductions = 1 WHERE week_id = ? AND user_id = ?")
      .run(futureWeekId, members[0].id);
    db.prepare("UPDATE users SET package_deduction_total = 1 WHERE id = ?").run(members[0].id);
    const todayBefore = dayFacts(weekId)[0];

    await saveScoresAction(adjustmentForm(weekId, members[0].id, 1));

    expect(dayFacts(weekId)[0]).toEqual(todayBefore);
    expect(schedule(weekId).deductionSkips.filter((skip) => skip.userId === members[0].id).map((skip) => skip.round))
      .toEqual([2, 3]);
    expect(schedule(futureWeekId).deductionSkips.filter((skip) => skip.userId === members[0].id)).toEqual([]);
    expect(db.prepare("SELECT package_deduction_total AS total FROM users WHERE id = ?").get(members[0].id))
      .toEqual({ total: 2 });
  });

  it("同日扣包调整后再次只改积分，也不能绕开今天的名单保护", async () => {
    const weekId = createWeek();
    await saveScoresAction(adjustmentForm(weekId, members[0].id, 1));
    const before = dayFacts(weekId);
    const scoreOnly = adjustmentForm(weekId, members[5].id, 0);
    scoreOnly.set(`score_${members[5].id}`, "999");

    await saveScoresAction(scoreOnly);

    expect(dayFacts(weekId)[0]).toEqual(before[0]);
    expect(dayFacts(weekId).slice(1)).not.toEqual(before.slice(1));
    expect(namesOn(weekId, 1)).toEqual(["F:1", "F:2", "B:2", "C:2", "D:2"]);
    const turns = schedule(weekId).assignments.map((assignment) => `${assignment.member.userId}:${assignment.round}`);
    expect(new Set(turns).size).toBe(turns.length);
  });

  it("历史扣包已顺延到本周后，历史页输入-1冲销当前余额且再次顺延不复活", async () => {
    const oldWeekId = createWeek("2026-09-19");
    const weekId = createWeek("2026-10-03");
    db.prepare("UPDATE weekly_scores SET package_deductions = 2 WHERE week_id = ? AND user_id = ?")
      .run(oldWeekId, members[0].id);
    db.prepare("UPDATE users SET package_deduction_total = 2 WHERE id = ?").run(members[0].id);
    rolloverExpiredPackageDeductions(db, "2026-10-03");
    expect(schedule(weekId).deductionSkips.filter((skip) => skip.userId === members[0].id)).toHaveLength(2);
    const todayBefore = dayFacts(weekId)[0];

    await saveScoresAction(adjustmentForm(oldWeekId, members[0].id, -1));
    rolloverExpiredPackageDeductions(db, "2026-10-03");

    expect(dayFacts(weekId)[0]).toEqual(todayBefore);
    expect(schedule(weekId).deductionSkips.filter((skip) => skip.userId === members[0].id)).toHaveLength(1);
    expect(db.prepare("SELECT package_deduction_total AS total FROM users WHERE id = ?").get(members[0].id))
      .toEqual({ total: 1 });
    expect(db.prepare("SELECT package_deductions AS amount FROM weekly_scores WHERE week_id = ? AND user_id = ?")
      .get(oldWeekId, members[0].id)).toEqual({ amount: 2 });
  });

  it("管理员鉴权失败时不能改变积分、扣包或发包安排", async () => {
    const weekId = createWeek();
    const before = dayFacts(weekId);
    const form = adjustmentForm(weekId, members[0].id, 1);
    vi.mocked(requireAdmin).mockRejectedValueOnce(new Error("administrator required"));

    await expect(saveScoresAction(form)).rejects.toThrow("administrator required");

    expect(dayFacts(weekId)).toEqual(before);
    expect(db.prepare("SELECT package_deduction_total AS total FROM users WHERE id = ?").get(members[0].id))
      .toEqual({ total: 0 });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
