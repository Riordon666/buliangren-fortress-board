import { describe, expect, it } from "vitest";
import { compareScores, getHonorees, matchNickname } from "@/lib/battle-summary";
import { buildWeeklyReportSvg } from "@/lib/report-image";
import type { ScoreRow, ScoreWeek } from "@/lib/types";

const week: ScoreWeek = { id: 1, eventDate: "2026-12-12", title: "甲 & 乙", status: "published" };
function entry(userId: number, score: number, rank: number): ScoreRow {
  return {
    userId, score, rank, displayName: `成员<${userId}>`, avatarUrl: null, note: null,
    username: "not-displayed", packageRound: null, packageDeductions: 0, packageDeductionTotal: 0, packageDeductionPending: 0
  };
}

describe("榜单和群战报的同分口径", () => {
  const rows = [
    entry(1, 168, 1), entry(2, 168, 1), entry(3, 140, 3), entry(4, 140, 3),
    entry(5, 40, 5), entry(6, 40, 5), entry(7, 0, 7)
  ];

  it("三杰和战报沿用完整榜名次，跨展示人数注明其余并列者", () => {
    expect(getHonorees(rows, 3)).toEqual({ visible: rows.slice(0, 3), moreLabel: "另有 1 人并列第 3 名" });
    expect(getHonorees(rows, 5)).toEqual({ visible: rows.slice(0, 5), moreLabel: "另有 1 人并列第 5 名" });
    const svg = buildWeeklyReportSvg({ week, rows, sentDays: 4 });
    expect([...svg.matchAll(/class="rank">(\d+)</g)].map((match) => Number(match[1]))).toEqual([1, 1, 3, 3, 5]);
    expect(svg).toContain("另有 1 人并列第 5 名");
    expect(svg).toContain("第一轮资格 6 人");
    expect(svg).toContain("后续轮次资格 4 人");
    expect(svg).toContain("成员&lt;2&gt;");
    expect(svg).toContain("甲 &amp; 乙");
    expect(svg).not.toContain("not-displayed");
    expect(svg).not.toContain("未发布");
  });

  it("全零不评选榜首，草稿图标出未发布", () => {
    const zero = [entry(1, 0, 1), entry(2, 0, 1)];
    expect(getHonorees(zero, 3)).toEqual({ visible: [], moreLabel: null });
    const svg = buildWeeklyReportSvg({ week: { ...week, status: "draft" }, rows: zero, sentDays: 0 });
    expect(svg).toContain("等待成绩");
    expect(svg).toContain("草稿 · 未发布");
    expect(svg).not.toContain('class="rank"');
  });

  it("姓名搜索兼容大小写、全角和两端空格", () => {
    expect(matchNickname("小米ＳＵ７", " su7 ")).toBe(true);
    expect(matchNickname("小米ＳＵ７", "S7")).toBe(false);
  });
});

it("成员对比保持选择顺序、竞赛排名及相对首位的分差，不把缺席或未来周当作本期", () => {
  const people = [1, 2, 3].map((id) => ({ id, displayName: `同伴${id}` }));
  const eventDate = "2026-12-12";
  const { summary, data } = compareScores([3, 1, 2], people, [
    { userId: 2, score: 40, rank: 4, eventDate: "2026-12-05" },
    { userId: 2, score: 180, rank: 1, eventDate: "2026-12-19" },
    { userId: 3, score: 140, rank: 3, eventDate },
    { userId: 1, score: 168, rank: 1, eventDate }
  ], eventDate);
  expect(summary.map((member) => member.id)).toEqual([3, 1, 2]);
  expect(summary[1]).toMatchObject({ scoreDelta: 28, rankDelta: 2 });
  expect(summary[2]).toMatchObject({ scoreDelta: null, rankDelta: null });
  expect(data.map((item) => item.eventDate)).toEqual(["2026-12-05", eventDate, "2026-12-19"]);
  expect(data[1]).toMatchObject({ score1: 168, rank1: 1, score3: 140, rank3: 3 });
});
