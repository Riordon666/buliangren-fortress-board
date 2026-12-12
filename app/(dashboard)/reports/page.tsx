import { ArrowUpRight, Medal, Target, TrendingUp, UsersRound } from "lucide-react";
import { Avatar } from "@/components/avatar";
import { WeekPicker } from "@/components/week-picker";
import { ReportShare } from "@/components/report-share";
import { getCurrentWeek, getLeaderboardRows, getPackageDayStatuses, getScoreOverview, getWeeks } from "@/lib/data";
import { getWeeklyHighlights } from "@/lib/insights";
import { getHonorees } from "@/lib/battle-summary";
import { PACKAGE_DAYS } from "@/lib/package-plan";
import { requireReadyUser } from "@/lib/auth";

export const metadata = { title: "每周战报" };

export default async function ReportsPage({ searchParams }: { searchParams: Promise<{ week?: string }> }) {
  const user = await requireReadyUser();
  const requestedId = Number((await searchParams).week);
  const weeks = getWeeks(user.role === "admin");
  const week = weeks.find((item) => item.id === requestedId) ?? getCurrentWeek();
  if (!week) return <div className="empty-state">还没有可生成的战报。</div>;
  const rows = getLeaderboardRows(week);
  const previousWeek = weeks.find((item) => item.status !== "draft" && item.eventDate < week.eventDate);
  const overview = getScoreOverview(rows);
  const highlights = getWeeklyHighlights(rows, previousWeek ? getLeaderboardRows(previousWeek) : []);
  const { visible, moreLabel } = getHonorees(rows, 5);
  const leaders = rows.filter((row) => row.rank === 1 && row.score > 0);
  const statuses = getPackageDayStatuses(week.id);
  const automated = statuses.filter((item) => item.confirmationSource === "automatic").length;
  return (
    <div className="page-stack reports-page">
      <header className="page-hero">
        <div><h1>每周战报</h1></div>
        <WeekPicker weeks={weeks} selectedId={week.id} basePath="/reports" />
      </header>
      <section className="panel report-cover">
        <div className="report-total">
          <small>{week.eventDate}　/　组织总分</small>
          <strong>{overview.totalScore.toLocaleString("zh-CN")}</strong>
        </div>
        <div className="report-numbers">
          <div><span>参战成员</span><b>{overview.participants} / {rows.length}</b></div>
          <div><span>达到 40 分</span><b>{highlights.firstRoundCount} 人</b></div>
          <div><span>达到 60 分</span><b>{highlights.laterRoundCount} 人</b></div>
          <div><span>发包确认</span><b>{statuses.length} / {PACKAGE_DAYS} 天</b></div>
        </div>
        <div className="report-sharing">
          {week.status === "draft"
            ? <p>草稿尚未发布，请先核对数据。</p>
            : <p>含系统自动确认 {automated} 天，发群前请核对。</p>}
          <ReportShare key={week.id} weekId={week.id} eventDate={week.eventDate} />
        </div>
      </section>
      {overview.participants ? <section className="report-main-grid">
        <article className="panel report-highlights">
          <div className="panel-heading"><h2>本周亮点</h2></div>
          <div className="highlight-list">
            <div><Medal size={22} /><span><small>{leaders.length > 1 ? "并列榜首" : "本周榜首"}</small>
              <strong>{leaders.map((row) => row.displayName).join("、")}</strong></span>
              <b>{overview.topScore} 分</b>
            </div>
            {highlights.mostImproved
              ? <div><TrendingUp size={22} /><span><small>较上期进步最多</small><strong>{highlights.mostImproved.row.displayName}</strong></span><b>+{highlights.mostImproved.scoreDelta} 分</b></div>
              : <div><Target size={22} /><span><small>参战均分</small><strong>不计 0 分成员</strong></span><b>{overview.average} 分</b></div>}
            {highlights.rankRiser && highlights.rankRiser.row.score > 0
              ? <div><ArrowUpRight size={22} /><span><small>较上期排名跃升</small><strong>{highlights.rankRiser.row.displayName}</strong></span><b>上升 {highlights.rankRiser.rankRise} 位</b></div>
              : <div><UsersRound size={22} /><span><small>参战率</small><strong>{overview.participants} 名成员有分数</strong></span><b>{Math.round(overview.participants / rows.length * 100)}%</b></div>}
          </div>
        </article>
        <article className="panel report-top">
          <div className="panel-heading"><h2>本周前五</h2><span>{moreLabel || "同分并列"}</span></div>
          <div className="report-top-list">{visible.map((row) => (
            <div key={row.userId}>
              <span>#{row.rank}</span>
              <Avatar name={row.displayName} src={row.avatarUrl} size={36} />
              <strong>{row.displayName}</strong><b>{row.score} 分</b>
            </div>
          ))}</div>
        </article>
      </section> : <div className="panel compact-empty">等待成绩 · 录入本期分数后会生成榜单与亮点。</div>}
    </div>
  );
}
