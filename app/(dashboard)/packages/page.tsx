import Link from "next/link";
import { CircleMinus, ListOrdered, ShieldCheck } from "lucide-react";
import { Avatar } from "@/components/avatar";
import { PackageDayBrowser } from "@/components/package-day-browser";
import { WeekPicker } from "@/components/week-picker";
import { requireReadyUser } from "@/lib/auth";
import { canConfirmPackageDelivery } from "@/lib/permissions";
import { dayStatus, packageUrl, periodLabel, rosterDay } from "@/lib/daily";
import { getDailyCycles } from "@/lib/daily-cycles";
import { getCurrentWeek, getPackageDayStatuses, getPackageDeductionApplications, getPackageSchedule, getShanghaiDate, getWeeks } from "@/lib/data";
import { packageReviewVersion } from "@/lib/package-delivery";
import { FIRST_ROUND_MIN_SCORE, LATER_ROUND_MIN_SCORE, PACKAGES_PER_DAY } from "@/lib/package-plan";

export const metadata = { title: "发包安排" };

export default async function PackagesPage({ searchParams }: { searchParams: Promise<{ week?: string; date?: string }> }) {
  const user = await requireReadyUser();
  const params = await searchParams;
  const today = getShanghaiDate();
  const weeks = getWeeks(user.role === "admin");
  const selectedWeek = weeks.find((week) => week.id === Number(params.week)) ?? getCurrentWeek(today);
  if (!selectedWeek) return <div className="empty-state">还没有可以生成发包安排的统计周。</div>;

  const plan = getPackageSchedule(selectedWeek.id);
  const appliedDeductions = new Map(getPackageDeductionApplications(selectedWeek.id).map((item) => [item.userId, item.amount]));
  const actualAppliedDeductionCount = [...appliedDeductions.values()].reduce((sum, amount) => sum + amount, 0);
  const statuses = new Map(getPackageDayStatuses(selectedWeek.id).map((status) => [status.dayIndex, status]));
  const days = plan.days.map((day) => rosterDay(day, statuses.get(day.dayIndex)));
  const todayPlan = plan.days.find((day) => day.date === today);
  const cycles = getDailyCycles(today, selectedWeek, days);
  const version = todayPlan?.assignments.length && canConfirmPackageDelivery(user) && !statuses.has(todayPlan.dayIndex)
    ? packageReviewVersion(selectedWeek, todayPlan) : undefined;
  const isDraft = selectedWeek.status === "draft";

  return (
    <div className="page-stack packages-page dispatch">
      <header className="page-hero">
        <h1>发包安排</h1>
        <WeekPicker weeks={weeks} selectedId={selectedWeek.id} basePath="/packages" />
      </header>

      {isDraft && <p className="dispatch-banner">草稿预览 · 尚未向组员发布</p>}
      {!todayPlan && <aside className="dispatch-banner">
        <strong>{selectedWeek.eventDate > today ? "本期尚未开始" : "本期已结束"}</strong>
        {cycles.length > 0 && <Link href="/packages">回到今天 →</Link>}
      </aside>}

      {cycles.length > 1 && <nav className="dispatch-cycles" aria-label="跨期周六，两批发包需分别确认">
        {cycles.map(({ week, day }) => (
          <Link key={week.id} href={packageUrl(week.id, today)} aria-current={week.id === selectedWeek.id ? "page" : undefined}>
            <strong>{periodLabel(day.dayIndex)} · {week.eventDate.slice(5).replace("-", "/")}</strong>
            <span>{dayStatus(day, today)}</span>
          </Link>
        ))}
      </nav>}

      <div id="today-package">
        <PackageDayBrowser key={`${selectedWeek.id}:${params.date}:${today}`} days={days} week={selectedWeek} today={today}
          date={params.date} userId={user.id} reviewVersion={version} />
      </div>

      <details className="panel dispatch-rules">
        <summary><ShieldCheck size={20} /><b>排包规则</b>
          <span>首轮 {plan.firstRoundEligible} 人 · 后续 {plan.laterRoundEligible} 人</span>
        </summary>
        <ul>
          <li>从周六到下周六共 {days.length} 天，每天 {PACKAGES_PER_DAY} 席，共 {plan.totalSlots} 席。跨期周六两批名单需分别确认。</li>
          <li>按分数从高到低轮转，每轮从榜首重新开始。首轮至少 {FIRST_ROUND_MIN_SCORE} 分且不扣包，后续轮次至少 {LATER_ROUND_MIN_SCORE} 分。</li>
          <li>调整扣包后从明天起生效，今天和已确认名单不变。负责人未手动确认时，系统在北京时间 23:30 自动确认。</li>
        </ul>
      </details>

      <section className="panel deduction-board">
        <header className="deduction-board-heading">
          <div className="package-rule-title">
            <span className="section-icon deduction-icon"><CircleMinus size={19} /></span>
            <div><h2>累计扣包次数排行</h2><p className="deduction-note">这里仅记录扣包次数，不代表成员已经获得发包名额。</p></div>
          </div>
          <span className="deduction-summary"><ListOrdered size={15} />累计 {plan.totalDeductions} 次 · 本期承接 {plan.scheduledDeductionCount} 次 · 已实际扣 {actualAppliedDeductionCount} 次</span>
        </header>
        {plan.deductionRanking.length ? (
          <div className="deduction-ranking">
            {plan.deductionRanking.map((item) => {
              const actuallyApplied = appliedDeductions.get(item.member.userId) || 0;
              const outstanding = Math.max(0, item.scheduled - actuallyApplied);
              return (
              <article key={item.member.userId} className="deduction-rank-item">
                <span className="deduction-rank">#{String(item.rank).padStart(2, "0")}</span>
                <Avatar name={item.member.displayName} src={item.member.avatarUrl} size={40} />
                <div>
                  <strong>{item.member.displayName}</strong>
                  <small>{item.member.score} 分 · {item.member.score < FIRST_ROUND_MIN_SCORE ? "当前无发包资格" : item.member.score < LATER_ROUND_MIN_SCORE ? "仅有第一轮资格" : `本期承接 ${item.scheduled} 次 · 已实际扣 ${actuallyApplied} 次 · 本期计划跳过 ${item.applied} 次`}{outstanding > 0 ? ` · 待执行 ${outstanding} 次` : ""}</small>
                </div>
                <b>累计扣 {item.count} 次</b>
              </article>
              );
            })}
          </div>
        ) : (
          <div className="deduction-empty"><ShieldCheck size={18} />暂无累计扣包记录，所有符合条件的成员按正常顺序轮转。</div>
        )}
      </section>

      {plan.unfilledSlots > 0 && <div className="form-message error">本期有 {plan.unfilledSlots} 个空位。</div>}
    </div>
  );
}
