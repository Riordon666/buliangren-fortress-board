import path from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDbForTests, getDb } from "@/lib/db";
import { recordNextDayPackageAdjustment } from "@/lib/package-deductions";
import { confirmPackageDay } from "@/lib/package-delivery";
import { readPackageSchedule } from "@/lib/package-schedule";

let db: ReturnType<typeof getDb>;
let weekId: number;
let adminId: number;
let firstMemberId: number;

function facts() {
  return readPackageSchedule(db, weekId, "2026-10-03").days.map((day) => day.assignments.map((assignment) => ({
    memberId: assignment.member.userId, round: assignment.round, position: assignment.position,
    score: assignment.member.score, rank: assignment.member.rank
  })));
}

function adjust(amount: number) {
  return recordNextDayPackageAdjustment(db, {
    requestId: randomUUID(), sourceWeekId: weekId, userId: firstMemberId,
    adjustment: amount, createdBy: adminId, today: "2026-10-03"
  });
}

beforeEach(() => {
  closeDbForTests();
  vi.stubEnv("DATABASE_PATH", path.join(path.dirname(process.env.DATABASE_PATH!), `schedule-${randomUUID()}.db`));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-03T04:00:00.000Z"));
  db = getDb();
  adminId = (db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get() as { id: number }).id;
  db.prepare("UPDATE users SET is_active = 0").run();
  weekId = Number(db.prepare("INSERT INTO weeks (title, event_date, status) VALUES ('持久化测试', '2026-10-03', 'published')")
    .run().lastInsertRowid);
  for (const [index, name] of ["甲", "乙", "丙", "丁", "戊", "己"].entries()) {
    const id = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, roster_order) VALUES (?, ?, 'test-only', ?)")
      .run(`schedule-${index}`, name, index).lastInsertRowid);
    db.prepare("INSERT INTO weekly_scores (week_id, user_id, score) VALUES (?, ?, ?)").run(weekId, id, 120 - index * 10);
    if (!index) firstMemberId = id;
  }
});

afterEach(() => {
  closeDbForTests();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("明日起续排的持久化和只读查询", () => {
  it("增加后重启、减少后再重启，今天和完整续排不漂移，也不误确认未发日期", () => {
    const baseline = facts();
    expect(adjust(1)).toBe(1);
    const adjusted = facts();
    expect(adjusted[0]).toEqual(baseline[0]);
    expect(adjusted[1]).not.toEqual(baseline[1]);
    closeDbForTests();
    db = getDb();
    expect(facts()).toEqual(adjusted);
    expect(db.prepare("SELECT COUNT(*) AS count FROM package_day_statuses WHERE week_id = ?").get(weekId)).toEqual({ count: 0 });

    expect(adjust(-1)).toBe(-1);
    expect(facts()).toEqual(baseline);
    closeDbForTests();
    db = getDb();
    expect(facts()).toEqual(baseline);
  });

  it("已冻结的空今天确认后重启，启动补快照不会按后来补录的分数塞回成员", () => {
    db.prepare("UPDATE weekly_scores SET score = 0 WHERE week_id = ?").run(weekId);
    expect(adjust(1)).toBe(1);
    db.prepare("UPDATE weekly_scores SET score = 100 WHERE week_id = ?").run(weekId);
    expect(facts()[0]).toEqual([]);
    expect(facts()[1]).toHaveLength(5);
    expect(confirmPackageDay(db, { weekId, dayIndex: 0, source: "manual", markedBy: adminId })).toBe(true);
    const beforeRestart = facts();
    closeDbForTests();
    db = getDb();
    expect(facts()).toEqual(beforeRestart);
    expect(db.prepare("SELECT COUNT(*) AS count FROM package_assignments WHERE week_id = ? AND day_index = 0").get(weekId))
      .toEqual({ count: 0 });
    expect(db.prepare("SELECT COUNT(*) AS count FROM package_day_statuses WHERE week_id = ? AND day_index = 0").get(weekId))
      .toEqual({ count: 1 });
  });

  it("只读连接可读取完全相同的续排和冻结结果，读取不触发扣包维护", () => {
    adjust(1);
    confirmPackageDay(db, { weekId, dayIndex: 0, source: "manual", markedBy: adminId });
    const expected = readPackageSchedule(db, weekId, "2026-10-03");
    const readonly = new Database(process.env.DATABASE_PATH!, { readonly: true, fileMustExist: true });
    try {
      readonly.pragma("query_only = ON");
      expect(readPackageSchedule(readonly, weekId, "2026-10-03")).toEqual(expected);
      expect(readonly.prepare("SELECT total_changes() AS changes").get()).toEqual({ changes: 0 });
    } finally {
      readonly.close();
    }
  });
});
