import Database from "better-sqlite3";
import { addDateDays, getDateDayIndex } from "@/lib/shanghai-date";
import { freezePackageScheduleThrough, getProtectedDeductionCount } from "@/lib/package-schedule";

type PackageDeductionEvent = {
  requestId: string;
  sourceWeekId: number;
  effectiveWeekId: number | null;
  userId: number;
  amount: number;
  createdBy: number;
};

type PackageDeductionCorrection = {
  requestId: string;
  sourceWeekId: number;
  preferredWeekId: number | null;
  userId: number;
  amount: number;
  createdBy: number;
  protectedAmount?: number;
};

export function recordPackageDeduction(database: Database.Database, event: PackageDeductionEvent) {
  const member = database.prepare("SELECT id FROM users WHERE id = ? AND account_type = 'member'")
    .get(event.userId);
  if (!member) return false;
  const inserted = database.prepare(`
    INSERT OR IGNORE INTO package_deduction_events
      (request_id, source_week_id, effective_week_id, user_id, amount, created_by)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    event.requestId,
    event.sourceWeekId,
    event.effectiveWeekId,
    event.userId,
    event.amount,
    event.createdBy
  );
  if (!inserted.changes) return false;

  database.prepare(`
    UPDATE users SET package_deduction_total = package_deduction_total + ?,
      updated_at = CURRENT_TIMESTAMP WHERE id = ?
  `).run(event.amount, event.userId);

  if (event.effectiveWeekId) {
    database.prepare(`
      INSERT INTO weekly_scores (week_id, user_id, score, package_deductions)
      VALUES (?, ?, 0, ?)
      ON CONFLICT(week_id, user_id) DO UPDATE SET
        package_deductions = weekly_scores.package_deductions + excluded.package_deductions,
        updated_at = CURRENT_TIMESTAMP
    `).run(event.effectiveWeekId, event.userId, event.amount);
  } else {
    database.prepare(`
      UPDATE users SET package_deduction_pending = package_deduction_pending + ?,
        updated_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(event.amount, event.userId);
  }

  return true;
}

export function recordPackageDeductionCorrection(
  database: Database.Database,
  correction: PackageDeductionCorrection
) {
  const current = database.prepare(`
    SELECT package_deduction_total AS total, package_deduction_pending AS pending
    FROM users WHERE id = ? AND account_type = 'member'
  `).get(correction.userId) as { total: number; pending: number } | undefined;
  const amount = Math.min(correction.amount, current?.total || 0);
  if (amount <= 0) return 0;

  const existing = database.prepare(`
    SELECT amount FROM package_deduction_corrections
    WHERE request_id = ? AND user_id = ?
  `).get(correction.requestId, correction.userId);
  if (existing) return 0;

  let remaining = amount;
  let scheduledRemoved = 0;
  let pendingRemoved = 0;

  if (correction.preferredWeekId) {
    const scheduled = database.prepare(`
      SELECT ws.package_deductions AS amount,
        COALESCE((
          SELECT SUM(application.amount)
          FROM package_deduction_applications application
          WHERE application.week_id = ws.week_id AND application.user_id = ws.user_id
        ), 0) AS applied
      FROM weekly_scores ws
      WHERE ws.week_id = ? AND ws.user_id = ?
    `).get(correction.preferredWeekId, correction.userId) as { amount: number; applied: number } | undefined;
    scheduledRemoved = Math.min(remaining, Math.max(0, (scheduled?.amount || 0) - Math.max(scheduled?.applied || 0, correction.protectedAmount || 0)));
    remaining -= scheduledRemoved;
  }

  pendingRemoved = Math.min(remaining, current?.pending || 0);

  const inserted = database.prepare(`
    INSERT OR IGNORE INTO package_deduction_corrections
      (request_id, source_week_id, preferred_week_id, user_id, amount,
       scheduled_removed, pending_removed, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    correction.requestId,
    correction.sourceWeekId,
    correction.preferredWeekId,
    correction.userId,
    amount,
    scheduledRemoved,
    pendingRemoved,
    correction.createdBy
  );
  if (!inserted.changes) return 0;

  if (scheduledRemoved > 0 && correction.preferredWeekId) {
    database.prepare(`
      UPDATE weekly_scores
      SET package_deductions = package_deductions - ?, updated_at = CURRENT_TIMESTAMP
      WHERE week_id = ? AND user_id = ?
    `).run(scheduledRemoved, correction.preferredWeekId, correction.userId);
  }
  if (pendingRemoved > 0) {
    database.prepare(`
      UPDATE users SET package_deduction_pending = package_deduction_pending - ?,
        updated_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(pendingRemoved, correction.userId);
  }
  database.prepare(`
    UPDATE users SET package_deduction_total = package_deduction_total - ?,
      updated_at = CURRENT_TIMESTAMP WHERE id = ?
  `).run(amount, correction.userId);
  return amount;
}

export function findNextDayDeductionWeek(database: Database.Database, sourceWeekId: number, today: string) {
  const tomorrow = addDateDays(today, 1);
  // Prefer the selected cycle, including a newly created draft. Only move on
  // when it has no dates left after today; never apply one change to two cycles.
  return database.prepare(`
    SELECT id, event_date AS eventDate FROM weeks
    WHERE status != 'locked' AND date(event_date, '+7 days') >= ? AND (
      id = ? OR event_date >= (SELECT event_date FROM weeks WHERE id = ?)
    )
    ORDER BY (id = ?) DESC, event_date ASC, id ASC LIMIT 1
  `).get(tomorrow, sourceWeekId, sourceWeekId, sourceWeekId) as { id: number; eventDate: string } | undefined;
}

export function hasPackageAdjustment(database: Database.Database, requestId: string, userId: number) {
  return Boolean(database.prepare(`
    SELECT 1 FROM package_deduction_events WHERE request_id = ? AND user_id = ?
    UNION ALL SELECT 1 FROM package_deduction_corrections WHERE request_id = ? AND user_id = ? LIMIT 1
  `).get(requestId, userId, requestId, userId));
}

export function recordNextDayPackageAdjustment(database: Database.Database, input: {
  requestId: string; sourceWeekId: number; userId: number; adjustment: number; createdBy: number; today: string;
}) {
  return database.transaction(() => {
    if (!Number.isInteger(input.adjustment) || !input.adjustment || Math.abs(input.adjustment) > 99 ||
      hasPackageAdjustment(database, input.requestId, input.userId)) return 0;
    const member = database.prepare("SELECT id FROM users WHERE id = ? AND account_type = 'member' AND is_active = 1 AND deleted_at IS NULL")
      .get(input.userId);
    if (!member) return 0;
    const target = findNextDayDeductionWeek(database, input.sourceWeekId, input.today);
    if (target) {
      freezePackageScheduleThrough(database, target.id, target.eventDate, getDateDayIndex(target.eventDate, input.today));
      // A member's outstanding deductions are permanent. If the old policy
      // parked them in a later cycle, bring only unconsumed, unrolled balances
      // forward. Historical and today's promised skips are never cancelled.
      const later = database.prepare(`
        SELECT ws.week_id AS weekId, w.event_date AS eventDate, ws.package_deductions AS amount
        FROM weekly_scores ws JOIN weeks w ON w.id = ws.week_id
        WHERE ws.user_id = ? AND w.event_date > ? AND w.status != 'locked' AND ws.package_deductions > 0
          AND NOT EXISTS (SELECT 1 FROM package_deduction_rollovers r WHERE r.source_week_id = ws.week_id AND r.user_id = ws.user_id)
        ORDER BY w.event_date
      `).all(input.userId, target.eventDate) as Array<{ weekId: number; eventDate: string; amount: number }>;
      let moved = 0;
      for (const row of later) {
        const amount = Math.max(0, row.amount - getProtectedDeductionCount(database, row.weekId, input.userId));
        if (!amount) continue;
        database.prepare("UPDATE weekly_scores SET package_deductions = package_deductions - ?, updated_at = CURRENT_TIMESTAMP WHERE week_id = ? AND user_id = ?")
          .run(amount, row.weekId, input.userId);
        moved += amount;
      }
      const pending = (database.prepare("SELECT package_deduction_pending AS amount FROM users WHERE id = ?")
        .get(input.userId) as { amount: number }).amount;
      if (moved + pending > 0) {
        database.prepare(`
          INSERT INTO weekly_scores (week_id, user_id, score, package_deductions) VALUES (?, ?, 0, ?)
          ON CONFLICT(week_id, user_id) DO UPDATE SET package_deductions = package_deductions + excluded.package_deductions,
            updated_at = CURRENT_TIMESTAMP
        `).run(target.id, input.userId, moved + pending);
        database.prepare("UPDATE users SET package_deduction_pending = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(input.userId);
      }
    }
    if (input.adjustment > 0) {
      return recordPackageDeduction(database, { ...input, effectiveWeekId: target?.id || null, amount: input.adjustment })
        ? input.adjustment : 0;
    }
    const protectedAmount = target ? getProtectedDeductionCount(database, target.id, input.userId) : 0;
    const scheduled = target ? (database.prepare("SELECT package_deductions AS amount FROM weekly_scores WHERE week_id = ? AND user_id = ?")
      .get(target.id, input.userId) as { amount: number } | undefined)?.amount || 0 : 0;
    const pending = (database.prepare("SELECT package_deduction_pending AS amount FROM users WHERE id = ?")
      .get(input.userId) as { amount: number }).amount;
    const amount = Math.min(-input.adjustment, Math.max(0, scheduled - protectedAmount) + pending);
    if (!amount) return 0;
    return -recordPackageDeductionCorrection(database, {
      ...input, preferredWeekId: target?.id || null, amount, protectedAmount
    });
  }).immediate();
}
