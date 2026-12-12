import type { ScoreRow } from "@/lib/types";

// All view models consume the rank already computed by the leaderboard query.
export type BattleRow = Pick<ScoreRow, "userId" | "displayName" | "avatarUrl" | "rank" | "score" | "note"> & {
  rounds: number[];
};

export function getHonorees<T extends Pick<ScoreRow, "score" | "rank">>(rows: T[], limit: number) {
  const participants = rows.filter((row) => row.score > 0);
  const visible = participants.slice(0, limit);
  const last = visible.at(-1);
  const moreTied = last ? participants.slice(visible.length).filter((row) => row.rank === last.rank).length : 0;
  return {
    visible,
    moreLabel: last && moreTied ? `另有 ${moreTied} 人并列第 ${last.rank} 名` : null
  };
}

export function matchNickname(name: string, query: string) {
  const normalize = (value: string) => value.normalize("NFKC").trim().toLowerCase();
  return normalize(name).includes(normalize(query));
}

export type ComparisonMember = { id: number; displayName: string };
export type ComparisonTrend = { userId: number; eventDate: string; score: number; rank: number };

export function compareScores(
  selectedIds: number[],
  members: ComparisonMember[],
  trends: ComparisonTrend[],
  eventDate: string | null
) {
  const byId = new Map(members.map((member) => [member.id, member]));
  const selected = Array.from(new Set(selectedIds))
    .map((id) => byId.get(id))
    .filter((item): item is ComparisonMember => Boolean(item));
  const current = new Map<number, ComparisonTrend>();
  const dates = new Map<string, Record<string, string | number>>();
  for (const point of trends) {
    if (!selectedIds.includes(point.userId)) continue;
    if (point.eventDate === eventDate) current.set(point.userId, point);
    const item = dates.get(point.eventDate) ?? { eventDate: point.eventDate };
    item[`score${point.userId}`] = point.score;
    item[`rank${point.userId}`] = point.rank;
    dates.set(point.eventDate, item);
  }
  const reference = current.get(selected[0]?.id);
  const summary = selected.map((member) => {
    const row = current.get(member.id);
    return {
      ...member,
      row,
      scoreDelta: row && reference ? row.score - reference.score : null,
      rankDelta: row && reference ? reference.rank - row.rank : null
    };
  });
  const data = Array.from(dates.values()).sort((a, b) => String(a.eventDate).localeCompare(String(b.eventDate)));
  return { summary, data };
}
