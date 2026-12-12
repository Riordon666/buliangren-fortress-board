import { randomUUID } from "node:crypto";
import Link from "next/link";
import { CalendarPlus, ClipboardList, FileSpreadsheet, History, UsersRound } from "lucide-react";
import { AddMemberForm, AdminMemberList, CreateWeekForm, WeekManagementList } from "@/components/admin-forms";
import { ScoreImportForm, UndoImportForm } from "@/components/admin-settlement";
import { ScoreEditor } from "@/components/admin-score-editor";
import { WeekPicker } from "@/components/week-picker";
import { ONLINE_WINDOW_MS } from "@/lib/constants";
import { requireAdmin } from "@/lib/auth";
import { getAuditLogs, getCurrentWeek, getLeaderboardRows, getMembers, getPackageSchedule, getScoreOverview, getShanghaiDate, getWeeks, type AuditRow } from "@/lib/data";
import { getDb } from "@/lib/db";
import { recentImports } from "@/lib/admin-settlement";
import { FIRST_ROUND_MIN_SCORE, LATER_ROUND_MIN_SCORE, getPackageRoundsByMember } from "@/lib/package-plan";
import { addDateDays } from "@/lib/shanghai-date";
import type { ScoreWeek } from "@/lib/types";

export const metadata = { title: "管理员页面" };

const actionLabels: Record<string, string> = {
  "添加组员": "新增了一名组员",
  "添加游客": "新增了一个游客账号",
  "修改账号名称": "修改了账号名称",
  "设为游客": "将账号设为了游客",
  "转为组员": "将游客转为了组员",
  "重置组员密码": "重置了组员密码",
  "停用组员": "停用了一名组员",
  "恢复组员": "恢复了一名组员",
  "删除账号": "删除了一个账号",
  "确认今日已发包": "确认了今日发包",
  "系统自动确认发包": "自动确认了今日发包",
  "批量更新要塞分数": "更新了本周战绩",
  "新增扣包记录": "新增了扣包记录",
  "调整扣包记录": "调整了扣包记录",
  "导入要塞积分": "导入了本周战绩",
  "创建统计周": "创建了新的统计周",
  "重命名统计周": "修改了统计周名称",
  "删除统计周": "删除了一个统计周",
  "修改本人密码": "修改了自己的密码",
  "更新头像": "更新了个人头像",
  "修改统计周状态": "修改了统计周状态"
};

function parseSqliteDate(value: string | null) {
  if (!value) return null;
  return new Date(value.includes("T") ? value : `${value.replace(" ", "T")}Z`);
}

const tabs = [
  { id: "settle", label: "本周结算", icon: FileSpreadsheet },
  { id: "scores", label: "分数与扣包", icon: ClipboardList },
  { id: "accounts", label: "账号管理", icon: UsersRound },
  { id: "logs", label: "操作记录", icon: History }
];

function formatTime(value: string) {
  return parseSqliteDate(value)?.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
}

// Render allowlisted fields only. Old audit entries can contain sensitive details.
function auditDescription(row: AuditRow, weeks: ScoreWeek[], names: Map<number, string>) {
  if (!row.details) return row.targetName ?? "组织数据";
  try {
    const { weekId, sourceWeekId, effectiveFrom, before, after, memberCount, members, batchId, title } = JSON.parse(row.details);
    const week = weeks.find(item => item.id === (weekId ?? sourceWeekId));
    return [
      week?.eventDate || (typeof title === "string" ? title : ""),
      row.targetName,
      Number.isInteger(batchId) ? `批次 #${batchId}` : "",
      Number.isInteger(memberCount) ? `${memberCount} 人` : "",
      Number.isInteger(before) && Number.isInteger(after) ? `总分 ${before} → ${after}` : "",
      Array.isArray(members) ? members.map(m => `${names.get(m.userId) || "组员"} ${m.adjustment > 0 ? "+" : ""}${m.adjustment} 次`).join("、") : "",
      typeof effectiveFrom === "string" ? `${effectiveFrom} 起生效` : ""
    ].filter(Boolean).join(" · ") || "组织数据";
  } catch {
    return row.targetName ?? "组织数据";
  }
}

function AccountWorkspace({ adminId }: { adminId: number }) {
  const members = getMembers(true);
  const active = members.filter(m => m.isActive);
  const online = active.filter(member => {
    const seen = parseSqliteDate(member.lastSeenAt);
    return seen && Date.now() - seen.getTime() <= ONLINE_WINDOW_MS;
  });
  return <div className="aw-columns">
    <section className="panel member-management">
      <div className="panel-heading"><div>
        <h2>账号与在线状态</h2>
        <p>有效组员 {active.filter(m => m.accountType === "member").length} · 游客 {active.filter(m => m.accountType === "guest").length} · 待改初始密码 {active.filter(m => m.accountType === "member" && m.mustChangePassword).length}</p>
      </div><span className="live-indicator"><i />{online.length} 人在线</span></div>
      <AdminMemberList members={members} currentUserId={adminId} />
    </section>
    <AddMemberForm />
  </div>;
}

function HistoryWorkspace({ week, weeks }: { week: ScoreWeek | null; weeks: ScoreWeek[] }) {
  const imports = week ? recentImports(getDb(), week) : [];
  const names = new Map(getMembers().map(m => [m.id, m.displayName]));
  const audits = getAuditLogs(50);
  return <div className="aw-columns">
    <section className="panel aw-batches">
      <div className="panel-heading"><div><h2>本周导入批次</h2><p>仅支持撤回可完整核验且未发生后续冲突的批次。旧版记录只供查看。</p></div></div>
      {week && imports.map(batch => (
        <details key={batch.id}>
          <summary>#{batch.id} · {batch.filename || "积分表"} · {batch.eligible ? "可撤回" : "仅查看"}</summary>
          <p>{formatTime(batch.createdAt)} · {batch.actorName} · {batch.memberCount} 人</p>
          {batch.rows.length > 0 && <>
            <p>总分 {batch.before} → {batch.after} · {batch.rows.length} 人变动</p>
            <div className="aw-diffs">{batch.rows.map(row => <div key={row.userId}><span>{row.name}</span><b>{row.before} → {row.after}</b></div>)}</div>
            <UndoImportForm week={week} batchId={batch.id} count={batch.rows.length} eligible={batch.eligible} />
          </>}
        </details>
      ))}
      {!imports.length && <div className="empty-inline">本周没有导入记录。</div>}
    </section>
    <section className="panel audit-panel">
      <div className="panel-heading"><div><h2>最近操作记录</h2><p>全组织最近 50 条 · 北京时间</p></div></div>
      <div className="audit-list">
        {audits.map(audit => <article key={audit.id}>
          <div><strong>{audit.actorName || "系统"} · {actionLabels[audit.action] || audit.action}</strong>
            <span>{auditDescription(audit, weeks, names)}</span></div>
          <time>{formatTime(audit.createdAt)}</time>
        </article>)}
        {!audits.length && <div className="empty-inline">还没有管理员操作记录。</div>}
      </div>
    </section>
  </div>;
}

function ScoreWorkspace({ week }: { week: ScoreWeek }) {
  if (week.status === "locked") return <div className="panel compact-empty">本周已锁定，请在本周结算中核对后再解除锁定。</div>;
  const rounds = getPackageRoundsByMember(getPackageSchedule(week.id).assignments);
  const members = new Map(getMembers().map(m => [m.id, m.isActive]));
  const rows = getLeaderboardRows(week).filter(row => members.has(row.userId)).map(row => ({
    userId: row.userId, displayName: row.displayName, avatarUrl: row.avatarUrl, score: row.score, rank: row.rank,
    packageDeductions: row.packageDeductions, packageDeductionTotal: row.packageDeductionTotal,
    packageDeductionPending: row.packageDeductionPending, rounds: rounds.get(row.userId) || [], active: members.get(row.userId) === true
  }));
  return <ScoreEditor key={`${week.id}:${week.status}`} week={week} rows={rows} requestId={randomUUID()} />;
}

function SettlementWorkspace({ week, weeks, today }: { week: ScoreWeek | null; weeks: ScoreWeek[]; today: string }) {
  const lastSaturday = addDateDays(today, -((new Date(today + "T00:00:00Z").getUTCDay() + 1) % 7));
  const latest = weeks[0]?.eventDate;
  const suggestedDate = latest && latest >= lastSaturday ? addDateDays(latest, 7) : lastSaturday;
  const missing = !latest || latest < lastSaturday;
  const rows = week ? getLeaderboardRows(week) : [];
  const overview = getScoreOverview(rows);
  return <>
    {missing && <a className="aw-warning" href="#new-week"><CalendarPlus size={20} />{lastSaturday} 还未建周，先建草稿再导入，避免覆盖旧战绩。<b>建周 →</b></a>}
    <div className="aw-columns">
      <div className="aw-settle-stack">
      <section className="panel score-import-panel compact-score-import-panel">
        <div className="panel-heading">
          <div><h2>表格导入积分</h2><p>核对后再写入，导入前自动备份。</p></div>
          <a className="aw-cycle-link" href="#cycle-settings">建周与发布 ↓</a>
        </div>
        {!week ? <div className="compact-empty">请先创建统计周。</div>
          : week.status === "locked" ? <div className="compact-empty">本周已锁定，不可覆盖。</div>
          : <ScoreImportForm key={`${week.id}:${week.status}`} week={week} />}
        {week && <div className="aw-jumps">
          <Link href={`/admin?week=${week.id}&tab=scores`}>手动改分</Link>
          <Link href={`/packages?week=${week.id}`}>预览发包</Link>
          <Link href={`/admin?week=${week.id}&tab=logs`}>导入与撤回</Link>
        </div>}
      </section>
      {week && <section className="panel aw-overview">
        <h2>当前已录分概览</h2>
        <div className="aw-stats">
          <span>总分<b>{overview.totalScore.toLocaleString("zh-CN")}</b></span>
          <span>参战人数<b>{overview.participants} / {rows.length}</b></span>
          <span>{FIRST_ROUND_MIN_SCORE} 分达标<b>{rows.filter(row => row.score >= FIRST_ROUND_MIN_SCORE).length} 人</b></span>
          <span>{LATER_ROUND_MIN_SCORE} 分达标<b>{rows.filter(row => row.score >= LATER_ROUND_MIN_SCORE).length} 人</b></span>
        </div>
      </section>}
      </div>
      <div className="panel admin-tool-card week-admin-card" id="cycle-settings">
        <div className="panel-heading"><div><h2>新建统计周</h2><p>从周六开始，自动承接待执行扣包。草稿发布前仅管理员可见。</p></div></div>
        <CreateWeekForm key={week?.id} suggestedDate={suggestedDate} />
        <div className="week-list-heading"><strong>已有统计周</strong><span>删除前自动备份</span></div>
        <WeekManagementList weeks={weeks} currentWeekId={week?.id || null} today={today} />
      </div>
    </div>
  </>;
}

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ week?: string; tab?: string }> }) {
  const admin = await requireAdmin();
  const params = await searchParams;
  const tab = tabs.find(t => t.id === params.tab)?.id || "settle";
  const weeks = getWeeks(true);
  const today = getShanghaiDate();
  const week = weeks.find(w => w.id === Number(params.week)) || getCurrentWeek(today, true) || weeks[0] || null;
  return <div className="page-stack admin-page">
    <header className="page-hero">
      <div><h1>管理中心</h1></div>
      {week && tab !== "accounts" && <WeekPicker weeks={weeks} selectedId={week.id} basePath={`/admin?tab=${tab}`} />}
    </header>
    <nav className="aw-tabs" aria-label="管理工作区">
      {tabs.map(({ id, label, icon: Icon }) => (
        <Link key={id} href={`/admin?tab=${id}${week ? `&week=${week.id}` : ""}`} aria-current={tab === id ? "page" : undefined}>
          <Icon size={18} />{label}
        </Link>
      ))}
    </nav>
    {tab === "settle" && <SettlementWorkspace week={week} weeks={weeks} today={today} />}
    {tab === "accounts" && <AccountWorkspace adminId={admin.id} />}
    {tab === "scores" && (week ? <ScoreWorkspace week={week} /> : <div className="panel compact-empty">请先创建统计周。</div>)}
    {tab === "logs" && <HistoryWorkspace week={week} weeks={weeks} />}
  </div>;
}
