import { BattleBoard } from "@/components/battle-board";
import { WeekPicker } from "@/components/week-picker";
import { getCurrentWeek, getLeaderboardRows, getPackageSchedule, getScoreOverview, getWeeks } from "@/lib/data";
import { getPackageRoundsByMember } from "@/lib/package-plan";
import { requireReadyUser } from "@/lib/auth";

export const metadata = { title: "要塞分数统计" };

export default async function ScoresPage({ searchParams }: { searchParams: Promise<{ week?: string }> }) {
  const user = await requireReadyUser();
  const requestedId = Number((await searchParams).week);
  const weeks = getWeeks(user.role === "admin");
  const week = weeks.find((item) => item.id === requestedId) ?? getCurrentWeek();
  if (!week) return <div className="empty-state">还没有创建统计周。</div>;
  const rows = getLeaderboardRows(week);
  const rounds = getPackageRoundsByMember(getPackageSchedule(week.id).assignments);
  const boardRows = rows.map(({ userId, displayName, avatarUrl, note, score, rank }) => ({
    userId, displayName, avatarUrl, note, score, rank, rounds: rounds.get(userId) ?? []
  }));

  return (
    <div className="page-stack scores-page">
      <header className="page-hero">
        <div><h1>要塞分数统计</h1></div>
        <WeekPicker weeks={weeks} selectedId={week.id} />
      </header>
      <BattleBoard key={week.id} rows={boardRows} overview={getScoreOverview(rows)} viewerId={user.id} />
    </div>
  );
}
