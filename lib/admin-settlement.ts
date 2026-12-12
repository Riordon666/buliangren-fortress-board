import type { Database } from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { findNextDayDeductionWeek, hasPackageAdjustment, recordNextDayPackageAdjustment } from "@/lib/package-deductions";
import { freezePackageScheduleThrough } from "@/lib/package-schedule";
import { addDateDays, getDateDayIndex, getShanghaiDate } from "@/lib/shanghai-date";
import { recordScoreChange } from "@/lib/score-changes";
import type { ScoreWeek } from "@/lib/types";

export class SettlementError extends Error {}

type Member = {
  userId: number;
  name: string;
  score: number;
  total: number;
  active: number;
};

function editableWeek(db: Database, weekId: number) {
  const week = db.prepare("SELECT id, title, event_date AS eventDate, status FROM weeks WHERE id = ?")
    .get(weekId) as ScoreWeek | undefined;
  if (!week) throw new SettlementError("统计周不存在，请重新选周。");
  if (week.status === "locked") throw new SettlementError("该周已锁定，本次未修改任何积分或扣包。");
  return week;
}

function membersForWeek(db: Database, week: ScoreWeek) {
  return db.prepare(`
    SELECT u.id AS userId, u.display_name AS name, ws.score,
      u.package_deduction_total AS total, u.is_active AS active
    FROM users u JOIN weekly_scores ws ON ws.user_id = u.id
    WHERE ws.week_id = ? AND u.account_type = 'member' AND u.deleted_at IS NULL
      AND (u.is_active = 1 OR ? < (SELECT MAX(event_date) FROM weeks WHERE event_date <= ? AND status != 'draft'))
    ORDER BY u.id
  `).all(week.id, week.eventDate, getShanghaiDate()) as Member[];
}

function audit(db: Database, actor: number, action: string, details: object) {
  db.prepare("INSERT INTO audit_logs (actor_user_id, action, details) VALUES (?, ?, ?)")
    .run(actor, action, JSON.stringify(details));
}

function changeScore(db: Database, weekId: number, actorUserId: number, requestId: string,
  userId: number, previousScore: number, newScore: number, source: "manual" | "import") {
  if (previousScore === newScore) return;
  const logged = recordScoreChange(db, { weekId, actorUserId, requestId, userId, previousScore, newScore, source });
  if (!logged) throw new SettlementError("这笔修改已经提交，请刷新页面查看最新战绩。");
  const result = db.prepare(`
    UPDATE weekly_scores SET score = ?, updated_at = CURRENT_TIMESTAMP
    WHERE week_id = ? AND user_id = ? AND score = ?
  `).run(newScore, weekId, userId, previousScore);
  if (result.changes !== 1) throw new SettlementError("积分已发生变化，请刷新后重新核对。");
}

export function parseScore(raw: unknown) {
  if (typeof raw === "number") return Number.isInteger(raw) && raw >= 0 && raw <= 99999 ? raw : null;
  if (typeof raw !== "string" || !/^\d+$/.test(raw.trim())) return null;
  const score = Number(raw);
  return score <= 99999 ? score : null;
}

function normalize(name: string) {
  return name.normalize("NFKC").trim().toLocaleLowerCase("zh-CN");
}

function digest(data: unknown) {
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}

// Include event order (so changing back to the same number is still a conflict),
// confirmed days and any frozen queue. Never undo by replacing a database file.
function revision(db: Database, week: ScoreWeek, members: Member[]) {
  const lastChange = db.prepare("SELECT MAX(id) FROM score_change_events WHERE week_id = ?").pluck().get(week.id);
  const lastSent = db.prepare("SELECT MAX(id) FROM package_day_statuses WHERE week_id = ?").pluck().get(week.id);
  const queue = db.prepare("SELECT through_day_index, assignments_json, deduction_skips_json FROM package_plan_checkpoints WHERE week_id = ?").get(week.id);
  return digest([week, members.map(({ userId, name, score, active }) => [userId, name, score, active]), lastChange, lastSent, queue]);
}

export type ImportRow = { name: string; score: number };
export function previewImport(db: Database, weekId: number, imported: ImportRow[]) {
  const week = editableWeek(db, weekId);
  const members = membersForWeek(db, week);
  const byName = new Map(members.map(member => [normalize(member.name), member]));
  if (byName.size !== members.length) throw new SettlementError("该周存在同名组员，请先处理重名再导入。");
  const rows = imported.map(({ name, score }) => {
    const key = normalize(name);
    const member = byName.get(key);
    if (!member) throw new SettlementError(`组员“${name.slice(0, 40)}”不存在或重复填写，请核对名单。`);
    byName.delete(key);
    return { userId: member.userId, name: member.name, before: member.score, after: score };
  });
  if (byName.size) throw new SettlementError(`缺少组员：${[...byName.values()].slice(0, 6).map(m => m.name).join("、")}。`);
  return {
    week, rows, fingerprint: digest([revision(db, week, members), rows]),
    before: rows.reduce((sum, r) => sum + r.before, 0),
    after: rows.reduce((sum, r) => sum + r.after, 0),
    changed: rows.filter(r => r.before !== r.after).length
  };
}

export type ImportPreview = ReturnType<typeof previewImport>;

export function commitImport(db: Database, weekId: number, imported: ImportRow[], fingerprint: string,
  actor: number, filename: string) {
  return db.transaction(() => {
    const preview = previewImport(db, weekId, imported);
    if (preview.fingerprint !== fingerprint) throw new SettlementError("预览后名单、分数、统计周或发包状态已变，请重新预览。");
    if (!preview.changed) throw new SettlementError("积分没有变化，无需重复导入。");
    const requestId = randomUUID();
    for (const row of preview.rows) {
      changeScore(db, weekId, actor, requestId, row.userId, row.before, row.after, "import");
    }
    audit(db, actor, "导入要塞积分", {
      weekId, requestId, filename, memberCount: preview.rows.length,
      changed: preview.changed, before: preview.before, after: preview.after,
      revision: revision(db, preview.week, membersForWeek(db, preview.week))
    });
    return preview;
  }).immediate();
}

type ImportBatch = { id: number; actorName: string; createdAt: string; details: string };
type ImportChange = { userId: number; name: string; before: number; after: number };

function readBatch(db: Database, week: ScoreWeek, batch: ImportBatch) {
  const details = JSON.parse(batch.details) as {
    revision?: string; requestId?: string; changed?: number; before?: number; after?: number;
    filename?: string; memberCount?: number;
  };
  const rows = details.requestId ? db.prepare(`
    SELECT e.user_id AS userId, u.display_name AS name,
      e.previous_score AS before, e.new_score AS after
    FROM score_change_events e JOIN users u ON e.user_id = u.id
    WHERE e.request_id = ? AND e.week_id = ? AND e.source = 'import' ORDER BY e.id
  `).all(details.requestId, week.id) as ImportChange[] : [];
  const eligible = Boolean(week.status !== "locked" && rows.length && details.changed === rows.length &&
    details.revision === revision(db, week, membersForWeek(db, week)));
  return {
    id: batch.id, actorName: batch.actorName, createdAt: batch.createdAt, rows, eligible,
    filename: details.filename, memberCount: details.memberCount, before: details.before, after: details.after
  };
}

function batches(db: Database, week: ScoreWeek, id?: number) {
  const query = db.prepare(`
    SELECT l.id, l.created_at AS createdAt, COALESCE(u.display_name, '管理员') AS actorName, l.details
    FROM audit_logs l LEFT JOIN users u ON u.id = l.actor_user_id
    WHERE l.action = '导入要塞积分' AND json_valid(l.details) AND json_extract(l.details, '$.weekId') = ?
      AND (? IS NULL OR l.id = ?)
    ORDER BY l.id DESC LIMIT 20
  `);
  return (query.all(week.id, id ?? null, id ?? null) as ImportBatch[]).map(batch => readBatch(db, week, batch));
}

export function recentImports(db: Database, week: ScoreWeek) {
  return batches(db, week);
}

export function undoableImport(db: Database, weekId: number, batchId: number) {
  const week = editableWeek(db, weekId);
  const batch = batches(db, week, batchId)[0];
  if (!batch?.eligible) throw new SettlementError("无法安全撤回：该批次缺少校验记录，或此后名单、战绩、统计周、冻结状态已有变化。");
  return batch;
}

export function undoImport(db: Database, weekId: number, batchId: number, actor: number) {
  return db.transaction(() => {
    const batch = undoableImport(db, weekId, batchId);
    const requestId = randomUUID();
    for (const row of batch.rows) {
      changeScore(db, weekId, actor, requestId, row.userId, row.after, row.before, "manual");
    }
    audit(db, actor, "撤回要塞积分导入", {
      weekId, requestId, batchId, memberCount: batch.rows.length, before: batch.after, after: batch.before
    });
    return batch.rows.length;
  }).immediate();
}

export type AdjustmentReceipt = {
  userId: number; name: string; requested: number; applied: number; total: number;
};

export type SaveResult = {
  success?: string; error?: string; adjustments?: AdjustmentReceipt[];
};

// A failed reduction may create checkpoints and transfer balances while finding
// eligible deductions. Roll back the savepoint if no adjustment was applicable.
function applyAdjustment(db: Database, input: Parameters<typeof recordNextDayPackageAdjustment>[1]) {
  const unchanged = new Error("no eligible adjustment");
  try {
    return db.transaction(() => {
      const applied = recordNextDayPackageAdjustment(db, input);
      if (!applied) throw unchanged;
      return applied;
    })();
  } catch (error) {
    if (error !== unchanged) throw error;
    return 0;
  }
}

export function editScores(db: Database, actor: number, weekId: number, requestId: string, form: FormData): SaveResult {
  return db.transaction(() => {
    const week = editableWeek(db, weekId);
    if (week.status !== form.get("weekStatus")) throw new SettlementError("该周发布状态已变化，请刷新后重新核对。");
    const members = new Map(membersForWeek(db, week).map(m => [m.userId, m]));
    const changes: { member: Member; score: number }[] = [];
    const adjustments: AdjustmentReceipt[] = [];
    for (const [key, raw] of form.entries()) {
      const field = /^(score|deduction_add)_(\d+)$/.exec(key);
      if (!field) continue;
      const id = Number(field[2]);
      const member = members.get(id);
      if (!member || String(id) !== field[2] || form.getAll(key).length !== 1) {
        throw new SettlementError("组员名单已变化或提交内容有重复，请刷新后重试。");
      }
      if (field[1] === "score") {
        const score = parseScore(raw);
        if (score === null) throw new SettlementError(`${member.name} 的分数不能为空，须为 0–99999 整数。`);
        const original = parseScore(form.get(`original_${id}`));
        if (original === null) throw new SettlementError("缺少原分数，请刷新页面再编辑。");
        if (score === original) continue;
        if (member.score !== original) {
          throw new SettlementError(`${member.name} 的分数已由 ${original} 变为 ${member.score}，本次填写 ${score}。整批未保存，请刷新后核对。`);
        }
        changes.push({ member, score });
      } else {
        if (typeof raw !== "string" || !/^-?\d{1,2}$/.test(raw)) throw new SettlementError(`${member.name} 的扣包调整必须为 -99 至 99 的整数。`);
        const requested = Number(raw);
        if (!requested) continue;
        if (!member.active) throw new SettlementError(`${member.name} 已停用，不能调整扣包。`);
        if (hasPackageAdjustment(db, requestId, id)) throw new SettlementError("本次调整已经提交，请刷新后核对。");
        if (String(member.total) !== form.get(`total_${id}`)) {
          throw new SettlementError(`${member.name} 的累计扣包已变为 ${member.total} 次。整批未保存，请刷新后核对。`);
        }
        adjustments.push({ userId: id, name: member.name, requested, applied: 0, total: member.total });
      }
    }
    if (!changes.length && !adjustments.length) throw new SettlementError("没有需要保存的改动。");
    const today = getShanghaiDate();
    const target = findNextDayDeductionWeek(db, weekId, today);
    const effectiveFrom = target ? (target.eventDate > today ? target.eventDate : addDateDays(today, 1)) : null;
    // Protect today's assignments before touching any scores in the same request.
    for (const adj of adjustments) {
      adj.applied = applyAdjustment(db, {
        requestId, sourceWeekId: weekId, userId: adj.userId, adjustment: adj.requested, createdBy: actor, today
      });
      adj.total += adj.applied;
    }
    const adjusted = adjustments.some(row => row.applied !== 0);
    if (adjusted) {
      if (target?.id !== week.id) freezePackageScheduleThrough(db, week.id, week.eventDate, getDateDayIndex(week.eventDate, today));
      audit(db, actor, "调整扣包记录", {
        requestId, sourceWeekId: weekId, effectiveWeekId: target?.id || null, effectiveFrom,
        adjustment: adjustments.reduce((sum, row) => sum + row.applied, 0),
        members: adjustments.map(row => ({ userId: row.userId, requested: row.requested, adjustment: row.applied }))
      });
      db.prepare(`
        INSERT INTO app_settings (key, value) VALUES ('package_plan_revision', '1')
        ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT), updated_at = CURRENT_TIMESTAMP
      `).run();
    }
    for (const { member, score } of changes) {
      changeScore(db, weekId, actor, requestId, member.userId, member.score, score, "manual");
    }
    if (changes.length) audit(db, actor, "批量更新要塞分数", { requestId, weekId, memberCount: changes.length });
    const result = changes.length ? [`已更新 ${changes.length} 人的分数。`] : [];
    if (adjusted) result.push(target
      ? `扣包从 ${effectiveFrom} 起生效（${target.eventDate} 统计周），今天和已发名单不变。`
      : "暂无可用周期，已调整待分配余额。");
    if (!adjusted && adjustments.length) result.push("没有可减少的未执行扣包，扣包记录未变。");
    return { success: result.join(""), adjustments };
  }).immediate();
}
