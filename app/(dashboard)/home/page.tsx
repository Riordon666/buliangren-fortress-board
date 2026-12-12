import Link from "next/link";
import { ArrowRight, Award, CalendarDays, ChevronRight, Gift, ShieldCheck, TrendingUp } from "lucide-react";
import { requireReadyUser } from "@/lib/auth";
import { Avatar } from "@/components/avatar";
import {
  getCurrentWeek, getMemberTrend, getPackageDayStatuses, getPackageDeductionApplications,
  getPackagePlanRows, getPackageSchedule, getScoreOverview, getShanghaiDate
} from "@/lib/data";
import { dayStatus, packageUrl, periodLabel, personalPlan, remainingPlanReason, rosterDay } from "@/lib/daily";
import { getDailyCycles } from "@/lib/daily-cycles";
import { getAchievements } from "@/lib/insights";
import { addDateDays } from "@/lib/shanghai-date";
import { FIRST_ROUND_MIN_SCORE, LATER_ROUND_MIN_SCORE } from "@/lib/package-plan";

export const metadata = { title: "我的作战室" };

function shortDate(date: string) {
  return date.slice(5).replace("-", "/");
}

export default async function HomePage() {
  const user = await requireReadyUser();
  const guest = user.accountType === "guest";
  const today = getShanghaiDate();
  const week = getCurrentWeek(today);
  if (!week) return <div className="empty-state">还没有已发布的统计周。</div>;
  const rows = getPackagePlanRows(week.id);
  const current = rows.find((row) => row.userId === user.id);
  const plan = getPackageSchedule(week.id);
  const statuses = getPackageDayStatuses(week.id);
  const days = plan.days.map((day) => rosterDay(day, statuses.find((item) => item.dayIndex === day.dayIndex)));
  const cycles = getDailyCycles(today, week, days);
  const todayCount = cycles.flatMap(({ day }) => day.seats.filter((seat) => seat.userId === user.id)).length;

  const deliveries = (
    <article className="panel brief-delivery">
      <div className="brief-title">
        <h2><Gift size={21} />{guest ? "今日发包" : "今日发包提醒"}</h2>
        <Link className="text-link" href="/packages">完整名单 <ArrowRight size={16} /></Link>
      </div>
      {!cycles.length && <p>今天不在已发布的发包周期内。</p>}
      {cycles.map(({ day, week: cycle }) => {
        const seats = day.seats.filter((seat) => seat.userId === user.id);
        return (
          <Link className={`brief-batch${seats.length ? " mine" : ""}`} key={cycle.id} href={packageUrl(cycle.id, today)}>
            <div>
              <strong>{cycles.length > 1 ? `${periodLabel(day.dayIndex)} · ${shortDate(cycle.eventDate)}` : `${shortDate(today)} · 第 ${day.dayIndex + 1} 天`}</strong>
              <span>{dayStatus(day, today)} <ChevronRight size={16} /></span>
            </div>
            {day.seats.length > 0 && <p>{guest ? day.seats.map((seat) => seat.displayName).join("、") :
              seats.length ? seats.map((seat) => `你在第 ${seat.position} 位 · 第 ${seat.round} 轮`).join("；") : "本批没有排到你"}</p>}
          </Link>
        );
      })}
    </article>
  );

  if (guest) {
    const overview = getScoreOverview(rows);
    return (
      <div className="page-stack home-page brief">
        <header className="page-hero">
          <div><h1>不良人 · 组织战况</h1><p>{week.title} · 游客只读</p></div>
        </header>
        <div className="brief-layout">
          {deliveries}
          <article className="panel brief-summary">
            <div className="brief-title"><h2>本期战绩</h2><Link className="text-link" href="/scores">排行榜 <ArrowRight size={16} /></Link></div>
            <dl className="brief-metrics">
              <div><dt>组织总分</dt><dd>{overview.totalScore}</dd></div>
              <div><dt>参战组员</dt><dd>{overview.participants}</dd></div>
              <div><dt>最高分</dt><dd>{overview.topScore}</dd></div>
            </dl>
            <p>首轮达标 {plan.firstRoundEligible} 人 · 后续达标 {plan.laterRoundEligible} 人</p>
          </article>
        </div>
        <nav className="brief-links" aria-label="组织资料">
          <Link href="/reports">本周战报 <ArrowRight size={17} /></Link>
          <Link href="/compare">成员对比 <ArrowRight size={17} /></Link>
          <Link href="/accessories">饰品资料 <ArrowRight size={17} /></Link>
        </nav>
      </div>
    );
  }

  const { calendar, next, upcomingSkips, seats } = personalPlan(days, plan.deductionSkips, user.id, today);
  const ended = days.at(-1)!.date < today;
  const trend = getMemberTrend(user.id).filter((point) => point.eventDate <= week.eventDate);
  const previous = trend.findLast((point) => point.eventDate < week.eventDate);
  const delta = previous && current ? current.score - previous.score : null;
  const previousLabel = previous?.eventDate === addDateDays(week.eventDate, -7) ? "较上周" : "较上次";
  const higher = current && rows.findLast((row) => row.score > current.score);
  const achievements = getAchievements(current, trend, seats.map((seat) => seat.round));
  const applied = getPackageDeductionApplications(week.id).find((item) => item.userId === user.id)?.amount ?? 0;
  const outstanding = Math.max(0, (current?.packageDeductions ?? 0) - applied);
  const firstSkip = upcomingSkips[0];
  const upcomingCount = upcomingSkips.reduce((sum, item) => sum + item.skipped.length, 0);
  const recent = trend.slice(-4);
  const maxScore = Math.max(1, ...recent.map((point) => point.score));
  const target = !current ? null : current.score < FIRST_ROUND_MIN_SCORE ? FIRST_ROUND_MIN_SCORE :
    current.score < LATER_ROUND_MIN_SCORE ? LATER_ROUND_MIN_SCORE : null;

  return (
    <div className="page-stack home-page brief">
      <header className="page-hero home-hero">
        <div>
          <p>{user.displayName} · {week.title}</p>
          <h1>{todayCount ? `今天有你的包${todayCount > 1 ? ` · ${todayCount} 席` : ""}` :
            !cycles.length ? "今天没有发包安排" : "今天没有排到你"}</h1>
        </div>
        <Avatar name={user.displayName} src={user.avatarUrl} size={58} />
      </header>
      <div className="brief-layout">
        <article className="panel brief-summary">
          <dl className="brief-metrics">
            <div><dt>本期分数</dt><dd>{current?.score ?? "—"}</dd>
              <small>{delta == null ? "暂无对比" : `${previousLabel} ${delta > 0 ? "+" : ""}${delta}`}</small></div>
            <div><dt>当前排名</dt><dd>{current && rows.some(row => row.score > 0) ? `#${current.rank}` : "—"}</dd><small>共 {rows.length} 人</small></div>
            <div><dt>本期席位</dt><dd>{seats.length}</dd><small>已确认 {calendar.filter(({ day }) => day.source).reduce((n, item) => n + item.seats.length, 0)} 席</small></div>
          </dl>
          {next ? <Link className="brief-next" href={packageUrl(week.id, next.day.date)}>
            <span>下次预计</span>
            <strong>{next.day.date === addDateDays(today, 1) ? "明天" : shortDate(next.day.date)} · 第 {next.seats[0].round} 轮 · 第 {next.seats[0].position} 位</strong>
            <ChevronRight size={18} />
          </Link> : <p className="brief-next">{remainingPlanReason(current, seats.length, ended, !!firstSkip)}</p>}
        </article>
        {deliveries}
      </div>
      <section className="panel brief-schedule">
        <div className="brief-title">
          <h2><CalendarDays size={21} />我的发包日历</h2>
          <Link className="text-link" href="/packages">查看排期 <ArrowRight size={16} /></Link>
        </div>
        <div className="brief-days">
          {calendar.map(({ day, seats: mine, skipped }) => (
            <Link key={day.date} href={packageUrl(week.id, day.date)} aria-current={day.date === today ? "date" : undefined}
              className={mine.length ? "has-seat" : ""}>
              <span>{day.date === today ? "今天" : day.weekday.replace("星期", "周")}</span>
              <b>{shortDate(day.date)}</b>
              <small>{mine.length ? `${day.source ? "已确认" : day.date >= today ? "预计" : "排期"}${mine.length}` : skipped.length ? "" : "—"}</small>
              {!!skipped.length && <em>{day.source ? "已扣" : day.date >= today ? "预计扣" : "计划扣"}{skipped.length}</em>}
            </Link>
          ))}
        </div>
        <div className="brief-balance">
          <b><ShieldCheck size={18} />{ended ? "本期已结束" : `本期待扣 ${outstanding} 次`}</b>
          <p>本期已扣 {applied} 次{firstSkip && ` · 首次预计 ${shortDate(firstSkip.day.date)} 第 ${firstSkip.skipped[0].round} 轮`}
            {!ended && outstanding > upcomingCount && ` · ${outstanding - upcomingCount} 次尚未排入，未执行将顺延`}
            {current && current.packageDeductionPending > 0 && ` · 另有 ${current.packageDeductionPending} 次待分配`}</p>
        </div>
      </section>
      <div className="brief-layout">
        <section className="panel brief-target">
          <div className="brief-title"><h2>下一目标</h2><Link className="text-link" href="/scores">完整排名 <ArrowRight size={16} /></Link></div>
          <strong>{higher && current ? `距上一名还差 ${higher.score - current.score} 分` :
            current?.score ? "本期排名第一" : "等待有效战绩"}</strong>
          <p>{target && current ? `距${target === FIRST_ROUND_MIN_SCORE ? "首轮" : "后续轮次"}资格还差 ${target - current.score} 分` :
            current ? "已达后续轮次资格线，实际席位以排期为准。" : "本期尚未录入你的成绩。"}</p>
        </section>
        <section className="panel brief-trend">
          <div className="brief-title"><h2><TrendingUp size={21} />近期战绩</h2><Link className="text-link" href="/profile">全部 <ArrowRight size={16} /></Link></div>
          {recent.length ? <div className="brief-bars">{recent.map((point) =>
            <Link key={point.weekId} href={`/scores?week=${point.weekId}`}>
              <b>{point.score}</b><i style={{ height: Math.max(2, point.score / maxScore * 40) }} /><span>{shortDate(point.eventDate)}</span>
            </Link>
          )}</div> : <p>暂无历史战绩。</p>}
        </section>
      </div>
      <section className="panel achievement-panel">
        <div className="brief-title"><h2><Award size={21} />本期成就</h2><Link className="text-link" href="/profile">查看历史 <ArrowRight size={15} /></Link></div>
        {achievements.length ? <div className="achievement-grid">{achievements.map((item) =>
          <article key={item.id} className={`achievement ${item.tone}`}><Award size={22} /><div><strong>{item.label}</strong><span>{item.description}</span></div></article>
        )}</div> : <p>暂无本期徽章。</p>}
      </section>
    </div>
  );
}
