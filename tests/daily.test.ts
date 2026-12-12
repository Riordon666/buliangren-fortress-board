import { describe, expect, it } from "vitest";
import { dayStatus, initialDay, personalPlan, remainingPlanReason, rosterDay } from "@/lib/daily";
import { generatePackagePlan } from "@/lib/package-plan";
import type { PackageDayStatus, ScoreRow } from "@/lib/types";

function member(userId: number, score = 100): ScoreRow {
  return {
    userId, displayName: "组员" + userId, username: "private", note: "private", avatarUrl: null, rank: userId,
    packageDeductions: 0, packageDeductionTotal: 0, packageDeductionPending: 0, packageRound: null, score
  };
}

const start = "2026-12-12";
const last = "2026-12-19";
const plan = generatePackagePlan(Array.from({ length: 24 }, (_, i) => member(i + 1)), start);
const days = plan.days.map((day) => rosterDay(day));
const manual: PackageDayStatus = { weekId: 1, dayIndex: 0, markedBy: 1, markedByName: "甲", confirmationSource: "manual", sentAt: "" };

describe("作战室与发包日历", () => {
  it("只传显示名单所需信息，保留日期、名次、席位和轮次", () => {
    expect(days[0].seats[0]).toEqual({ userId: 1, displayName: "组员1", avatarUrl: null, rank: 1, score: 100, position: 1, round: 1 });
    expect(JSON.stringify(days)).not.toContain("private");
  });

  it("跨期周六默认选中第八天；个人日历可定位其他日期，不接受超出本期的日期", () => {
    expect(initialDay(days, last).dayIndex).toBe(7);
    expect(initialDay(days, last, "2026-12-16").dayIndex).toBe(4);
    expect(initialDay(days, last, "2027-01-01").dayIndex).toBe(7);
  });

  it("区分计划、今天、历史未确认、无名单、人工和系统自动确认", () => {
    expect(dayStatus(days[1], start)).toBe("计划中");
    expect(dayStatus(days[0], start)).toBe("暂未发包");
    expect(dayStatus(days[0], last)).toBe("无确认记录");
    expect(dayStatus(rosterDay(plan.days[0], manual), start)).toBe("已手动确认");
    expect(dayStatus(rosterDay(plan.days[0], { ...manual, confirmationSource: "automatic" }), start)).toBe("系统自动确认");
    expect(dayStatus(rosterDay({ ...plan.days[0], assignments: [] }, manual), start)).toBe("暂无名单");
  });

  it("下次不重复今天的席位；同日多轮仍完整保留", () => {
    const mine = personalPlan(days, [], 1, start);
    expect(mine.seats).toHaveLength(2);
    expect(mine.next?.day.dayIndex).toBe(4);
    expect(mine.next?.seats[0]).toMatchObject({ round: 2, position: 5 });
    const solo = generatePackagePlan([member(1)], start);
    const soloDays = solo.days.map((day) => rosterDay(day));
    expect(personalPlan(soloDays, [], 1, start).calendar[0].seats).toHaveLength(5);
    expect(personalPlan(soloDays, [], 1, last).next).toBeUndefined();
  });

  it("个人扣包只列尚未确认的跳过日，低分和到期提示明确", () => {
    const skips = [{ dayIndex: 0, userId: 1, round: 2 }, { dayIndex: 2, userId: 1, round: 3 }];
    const mine = personalPlan([rosterDay(plan.days[0], manual), ...days.slice(1)], skips, 1, start);
    expect(mine.upcomingSkips.map((item) => item.day.dayIndex)).toEqual([2]);
    expect(remainingPlanReason(member(1, 25), 0, false, false)).toContain("15 分");
    expect(remainingPlanReason(member(1, 40), 1, false, false)).toContain("20 分");
    expect(remainingPlanReason(member(1, 60), 1, false, true)).toContain("扣包");
    expect(remainingPlanReason(member(1), 1, true, true)).toContain("结束");
  });
});
