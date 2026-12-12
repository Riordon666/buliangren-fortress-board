import { DeferredMemberComparison } from "@/components/deferred-charts";
import { requireReadyUser } from "@/lib/auth";
import { getAllMemberTrends, getCurrentWeek, getLeaderboardRows, getMembers } from "@/lib/data";

export const metadata = { title: "成员对比" };

export default async function ComparePage() {
  const user = await requireReadyUser();
  const members = getMembers(false)
    .filter((member) => member.accountType === "member")
    .map((member) => ({ id: member.id, displayName: member.displayName }));
  const currentWeek = getCurrentWeek();
  const leaders = currentWeek ? getLeaderboardRows(currentWeek).slice(0, 3).map((row) => row.userId) : [];
  const initialIds = Array.from(new Set([
    ...(user.accountType === "member" ? [user.id] : []),
    ...leaders,
    ...members.map((member) => member.id)
  ])).slice(0, 3);
  const trends = getAllMemberTrends().map(({ userId, eventDate, score, rank }) => ({ userId, eventDate, score, rank }));
  return (
    <div className="page-stack compare-page">
      <header className="page-hero"><div><h1>成员战绩对比</h1></div></header>
      {members.length
        ? <DeferredMemberComparison members={members} trends={trends} initialIds={initialIds} eventDate={currentWeek?.eventDate ?? null} />
        : <div className="compact-empty">还没有可对比的成员。</div>}
    </div>
  );
}
