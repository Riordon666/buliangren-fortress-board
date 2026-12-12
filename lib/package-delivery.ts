import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { recordDeductionApplications } from "@/lib/package-ledger";
import { PACKAGES_PER_DAY, type PackageDay } from "@/lib/package-plan";
import { savePackageDaySnapshot } from "@/lib/package-snapshots";
import { freezePackageScheduleThrough, readPackageSchedule } from "@/lib/package-schedule";
import type { ScoreWeek } from "@/lib/types";

export type PackageConfirmationSource = "manual" | "automatic";

type ConfirmPackageDayInput = {
  weekId: number;
  dayIndex: number;
  source: PackageConfirmationSource;
  markedBy?: number | null;
};

function addDays(date: string, offset: number) {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + offset)).toISOString().slice(0, 10);
}

export function getShanghaiClock(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    date: `${values.year}-${values.month}-${values.day}`,
    minutes: Number(values.hour) * 60 + Number(values.minute)
  };
}

// Fingerprint the actual seats independently to report which ones changed.
// Never freeze the submitted values: only the transaction's plan is authoritative.
export function packageReviewVersion(week: ScoreWeek, day: PackageDay) {
  const digest = (values: unknown[]) => createHash("sha256").update(JSON.stringify(values)).digest("base64url");
  return [
    digest([week.id, week.title, week.status, day.dayIndex, day.date]),
    ...Array.from({ length: PACKAGES_PER_DAY }, (_, i) => {
      const seat = day.assignments.find((item) => item.position === i + 1);
      return digest(seat ? [seat.position, seat.round, seat.member.userId, seat.member.displayName, seat.member.rank, seat.member.score] : []);
    })
  ].join(".");
}

export function confirmPackageDay(database: Database.Database, input: ConfirmPackageDayInput) {
  return confirmPackageDayTransaction(database, input) === true;
}

export function confirmReviewedPackageDay(database: Database.Database, input: {
  weekId: number; dayIndex: number; markedBy: number; version: string; mayConfirmDraft: boolean;
}) {
  return confirmPackageDayTransaction(database, { ...input, source: "manual" }, input);
}

function confirmPackageDayTransaction(database: Database.Database, input: ConfirmPackageDayInput, review?: {
  version: string; mayConfirmDraft: boolean;
}) {
  if (!Number.isInteger(input.weekId) || input.weekId <= 0 ||
    !Number.isInteger(input.dayIndex) || input.dayIndex < 0 || input.dayIndex > 7) {
    return false;
  }

  return database.transaction(() => {
    const week = database.prepare(`
      SELECT id, title, event_date AS eventDate, status FROM weeks WHERE id = ?
    `).get(input.weekId) as ScoreWeek | undefined;
    if (!week || (week.status === "draft" && (input.source === "automatic" || (review && !review.mayConfirmDraft)))) return false;

    if (database.prepare("SELECT 1 FROM package_day_statuses WHERE week_id = ? AND day_index = ?")
      .get(input.weekId, input.dayIndex)) return false;
    const plan = readPackageSchedule(database, input.weekId, week.eventDate);
    const day = plan.days[input.dayIndex];
    if (review) {
      if (day.date !== getShanghaiClock().date) return { error: "日期已变更，请查看今天的名单。" };
      const latest = packageReviewVersion(week, day).split(".");
      const seen = review.version.split(".");
      if (latest[0] !== seen[0]) return { error: "统计周信息已更新，请重新核对。" };
      const changes = latest.slice(1).flatMap((hash, i) => {
        if (hash === seen[i + 1]) return [];
        const seat = day.assignments.find((item) => item.position === i + 1);
        return [`第 ${i + 1} 位：${seat ? `${seat.member.displayName} · 第 ${seat.round} 轮 · ${seat.member.score} 分` : "空位"}`];
      });
      if (changes.length) return { error: `未确认，名单已变更。最新席位：${changes.join("；")}。请重新核对。` };
      if (!day.assignments.length) return { error: "当天没有可确认的名单。" };
    }
    // Freeze the queue progress before inserting the sent flag (empty is valid).
    freezePackageScheduleThrough(database, input.weekId, week.eventDate, input.dayIndex);
    const result = database.prepare(`
      INSERT OR IGNORE INTO package_day_statuses (
        week_id, day_index, marked_by, confirmation_source
      ) VALUES (?, ?, ?, ?)
    `).run(input.weekId, input.dayIndex, input.markedBy || null, input.source);
    if (!result.changes) return false;

    savePackageDaySnapshot(database, input.weekId, input.dayIndex, day?.assignments || []);
    recordDeductionApplications(database, input.weekId, input.dayIndex, plan.deductionSkips);
    database.prepare(`
      INSERT INTO audit_logs (actor_user_id, action, details)
      VALUES (?, ?, ?)
    `).run(
      input.markedBy || null,
      input.source === "automatic" ? "系统自动确认发包" : "确认今日已发包",
      JSON.stringify({
        weekId: input.weekId,
        dayIndex: input.dayIndex,
        source: input.source,
        members: (day?.assignments || []).map((assignment) => assignment.member.userId)
      })
    );
    return true;
  }).immediate();
}

export function autoConfirmDuePackageDays(database: Database.Database, now = new Date()) {
  const clock = getShanghaiClock(now);
  database.prepare(`
    INSERT OR IGNORE INTO app_settings (key, value)
    VALUES ('package_auto_confirm_start_date', ?)
  `).run(clock.date);
  const startDate = (database.prepare(`
    SELECT value FROM app_settings WHERE key = 'package_auto_confirm_start_date'
  `).get() as { value: string }).value;
  const dueThrough = clock.minutes >= 23 * 60 + 30 ? clock.date : addDays(clock.date, -1);
  if (dueThrough < startDate) return 0;

  const weeks = database.prepare(`
    SELECT id, event_date AS eventDate
    FROM weeks
    WHERE status != 'draft'
      AND event_date <= ?
      AND date(event_date, '+7 days') >= ?
    ORDER BY event_date ASC, id ASC
  `).all(dueThrough, startDate) as Array<{ id: number; eventDate: string }>;
  const dueDays = weeks.flatMap((week) => Array.from({ length: 8 }, (_, dayIndex) => ({
    weekId: week.id,
    dayIndex,
    date: addDays(week.eventDate, dayIndex)
  }))).filter((item) => item.date >= startDate && item.date <= dueThrough)
    .sort((left, right) => left.date.localeCompare(right.date) || left.dayIndex - right.dayIndex || left.weekId - right.weekId);

  let confirmed = 0;
  for (const day of dueDays) {
    if (confirmPackageDay(database, {
      weekId: day.weekId,
      dayIndex: day.dayIndex,
      source: "automatic",
      markedBy: null
    })) confirmed += 1;
  }
  return confirmed;
}
