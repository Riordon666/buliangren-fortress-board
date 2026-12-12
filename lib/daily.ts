import { FIRST_ROUND_MIN_SCORE, LATER_ROUND_MIN_SCORE, type PackageDay } from "@/lib/package-plan";
import type { DeductionSkip } from "@/lib/package-ledger";
import type { PackageDayStatus, ScoreRow } from "@/lib/types";

// Keep account fields and the deduction ledger out of interactive roster props.
export function rosterDay(day: PackageDay, status?: PackageDayStatus) {
  return {
    date: day.date,
    dayIndex: day.dayIndex,
    weekday: day.weekday,
    source: status?.confirmationSource,
    markedByName: status?.markedByName,
    seats: day.assignments.map(({ position, round, member }) => ({
      position, round, userId: member.userId, displayName: member.displayName,
      avatarUrl: member.avatarUrl, score: member.score, rank: member.rank
    }))
  };
}

export type RosterDay = ReturnType<typeof rosterDay>;

export function dayStatus(day: RosterDay, today: string) {
  if (!day.seats.length) return "暂无名单";
  if (day.source) return day.source === "automatic" ? "系统自动确认" : "已手动确认";
  if (day.date < today) return "无确认记录";
  return day.date === today ? "暂未发包" : "计划中";
}

export function initialDay(days: RosterDay[], today: string, date?: string) {
  const requested = days.find((day) => day.date === date);
  return requested ?? days.find((day) => day.date === today) ?? days[0];
}

export function packageUrl(weekId: number, date: string) {
  return `/packages?week=${weekId}&date=${date}`;
}

export function periodLabel(dayIndex: number) {
  return dayIndex === 0 ? "本期开局" : dayIndex === 7 ? "上期收尾" : `第 ${dayIndex + 1} 天`;
}

export function personalPlan(days: RosterDay[], skips: DeductionSkip[], userId: number, today: string) {
  const calendar = days.map((day) => ({
    day,
    seats: day.seats.filter((seat) => seat.userId === userId),
    skipped: skips.filter((skip) => skip.userId === userId && skip.dayIndex === day.dayIndex)
  }));
  const next = calendar.find(({ day, seats }) => day.date > today && !day.source && seats.length > 0);
  const upcomingSkips = calendar.filter(({ day, skipped }) => day.date >= today && !day.source && skipped.length > 0);
  const seats = calendar.flatMap((item) => item.seats);
  return { calendar, next, upcomingSkips, seats };
}

export function remainingPlanReason(row: ScoreRow | undefined, seatCount: number, ended: boolean, hasSkips: boolean) {
  if (ended) return "本期已结束，等待下一期安排。";
  if (!row) return "本期暂无成绩记录。";
  if (row.score < FIRST_ROUND_MIN_SCORE) return `距首轮资格还差 ${FIRST_ROUND_MIN_SCORE - row.score} 分。`;
  if (row.score < LATER_ROUND_MIN_SCORE && seatCount) return `本期只有首轮资格，距后续轮次还差 ${LATER_ROUND_MIN_SCORE - row.score} 分。`;
  if (hasSkips) return "后续有待执行扣包，本期暂无更多席位。";
  return seatCount ? "本期没有更多席位排到你。" : "已达资格线，本期暂未排到席位。";
}
