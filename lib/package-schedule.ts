import type Database from "better-sqlite3";
import { generatePackagePlan, type PackagePlanContinuation } from "@/lib/package-plan";
import { queryScoreRows } from "@/lib/score-read-model";
import { mergePackagePlanDays } from "@/lib/package-snapshot-view";
import type { PackageAssignmentSnapshot, ScoreRow } from "@/lib/types";

export function readPackageCheckpoint(database: Database.Database, weekId: number): PackagePlanContinuation | undefined {
  const row = database.prepare(`
    SELECT through_day_index AS throughDayIndex, assignments_json AS assignments,
      deduction_skips_json AS deductionSkips FROM package_plan_checkpoints WHERE week_id = ?
  `).get(weekId) as { throughDayIndex: number; assignments: string; deductionSkips: string } | undefined;
  return row ? {
    throughDayIndex: row.throughDayIndex,
    assignments: JSON.parse(row.assignments),
    deductionSkips: JSON.parse(row.deductionSkips)
  } : undefined;
}

// SELECT-only: shared by the website and any read-only fact consumers.
export function readPackageSchedule(database: Database.Database, weekId: number, eventDate: string, options: {
  rows?: ScoreRow[];
  deductionRows?: ScoreRow[];
} = {}) {
  const rows = options.rows ?? queryScoreRows(database, weekId, { activeOnly: true });
  let continuation = readPackageCheckpoint(database, weekId);
  let plan = generatePackagePlan(rows, eventDate, options.deductionRows ?? rows, continuation);
  const sentDays = database.prepare("SELECT day_index AS dayIndex FROM package_day_statuses WHERE week_id = ? ORDER BY day_index")
    .all(weekId) as Array<{ dayIndex: number }>;
  if (sentDays.length) {
    const snapshots = database.prepare(`
      SELECT a.week_id AS weekId, a.day_index AS dayIndex, a.position, a.round,
        a.user_id AS userId, u.display_name AS displayName, u.avatar_url AS avatarUrl,
        u.note, a.score_snapshot AS score, a.rank_snapshot AS rank
      FROM package_assignments a JOIN users u ON u.id = a.user_id
      WHERE a.week_id = ? ORDER BY a.day_index, a.position
    `).all(weekId) as PackageAssignmentSnapshot[];
    // Sent records always win, including an intentionally empty frozen day.
    const days = mergePackagePlanDays(plan.days, snapshots, sentDays.map((day) => day.dayIndex));
    const throughDayIndex = Math.max(continuation?.throughDayIndex ?? -1, ...sentDays.map((day) => day.dayIndex));
    continuation = {
      throughDayIndex,
      assignments: days.filter((day) => day.dayIndex <= throughDayIndex).flatMap((day) => day.assignments),
      deductionSkips: plan.deductionSkips.filter((skip) => skip.dayIndex <= throughDayIndex)
    };
    plan = generatePackagePlan(rows, eventDate, options.deductionRows ?? rows, continuation);
  }
  return plan;
}

export function freezePackageScheduleThrough(database: Database.Database, weekId: number, eventDate: string, throughDayIndex: number) {
  if (throughDayIndex < 0) return;
  const through = Math.min(7, throughDayIndex);
  const previous = readPackageCheckpoint(database, weekId);
  if (previous && previous.throughDayIndex >= through) return;
  const plan = readPackageSchedule(database, weekId, eventDate);
  database.prepare(`
    INSERT INTO package_plan_checkpoints (week_id, through_day_index, assignments_json, deduction_skips_json)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(week_id) DO UPDATE SET through_day_index = excluded.through_day_index,
      assignments_json = excluded.assignments_json, deduction_skips_json = excluded.deduction_skips_json,
      updated_at = CURRENT_TIMESTAMP
  `).run(weekId, through,
    JSON.stringify(plan.assignments.filter((item) => item.dayIndex <= through)),
    JSON.stringify(plan.deductionSkips.filter((item) => item.dayIndex <= through)));
}

export function getProtectedDeductionCount(database: Database.Database, weekId: number, userId: number) {
  const checkpointCount = readPackageCheckpoint(database, weekId)?.deductionSkips
    .filter((skip) => skip.userId === userId).length || 0;
  const applied = database.prepare(`
    SELECT COALESCE(SUM(amount), 0) AS amount FROM package_deduction_applications WHERE week_id = ? AND user_id = ?
  `).get(weekId, userId) as { amount: number };
  return Math.max(checkpointCount, applied.amount);
}
