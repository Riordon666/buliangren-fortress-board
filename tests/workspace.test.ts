import { describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db";
import { getAllMemberTrends, getCurrentWeek, getLeaderboardRows, getMemberTrend, getScoreChangeEvents } from "@/lib/data";
import { getAchievements } from "@/lib/insights";
import { recordScoreChange } from "@/lib/score-changes";
import { dashboardPath, withReturnPath } from "@/lib/return-path";
import { updateAvatarAction, changePasswordAction } from "@/app/profile/actions";

vi.mock("@/lib/auth", () => ({
  requireUser: async () => ({ id: 1, accountType: "guest" })
}));

describe("工作台数据口径", () => {
  it("个人和对比图的当期名次排除停用成员，草稿不占最近记录条数", () => {
    const db = getDb();
    const current = getCurrentWeek()!;
    const [first, second] = getLeaderboardRows(current);
    db.prepare("UPDATE users SET is_active=0 WHERE id=?").run(first.userId);
    const draftId = Number(db.prepare("INSERT INTO weeks(title,event_date,status) VALUES('未发布','2099-01-03','draft')").run().lastInsertRowid);
    db.prepare("INSERT INTO weekly_scores(week_id,user_id,score) VALUES(?,?,137)").run(draftId,second.userId);
    for (const weekId of [current.id, draftId]) {
      recordScoreChange(db, { requestId: crypto.randomUUID(), weekId, userId: second.userId, previousScore: 0, newScore: 137, source: "manual", actorUserId: 9 });
    }
    expect(getLeaderboardRows(current)[0].userId).toBe(second.userId);
    expect(getMemberTrend(second.userId).at(-1)).toMatchObject({ weekId: current.id, rank: 1 });
    expect(getAllMemberTrends().find(item => item.userId === second.userId && item.weekId === current.id)?.rank).toBe(1);
    expect(getScoreChangeEvents(second.userId,1).map(event => event.weekId)).toEqual([current.id]);
  });

  it("首轮分数达标有徽章，零分并列没有榜首徽章", () => {
    const row = getLeaderboardRows(getCurrentWeek()!)[0];
    expect(getAchievements({ ...row, rank: 9, score: 40 }, [])[0]?.id).toBe("qualifier");
    expect(getAchievements({ ...row, rank: 1, score: 0 }, [])).toEqual([]);
  });

  it("共享游客无法修改头像和密码，即使直接调用服务端操作", async () => {
    expect((await updateAvatarAction({},new FormData())).error).toContain("游客");
    expect((await changePasswordAction({},new FormData())).error).toContain("游客");
  });
});

describe("登录后返回组织原页面", () => {
  it("保留周和管理标签，过滤其他参数", () => {
    expect(dashboardPath("/packages?week=6&_rsc=1")).toBe("/packages?week=6");
    expect(dashboardPath("/packages?date=2026-12-14&week=6")).toBe("/packages?week=6&date=2026-12-14");
    expect(dashboardPath("/admin?tab=scores&week=11")).toBe("/admin?week=11&tab=scores");
    expect(withReturnPath("/profile?required=1","/packages?week=3")).toBe("/profile?required=1&next=%2Fpackages%3Fweek%3D3");
  });
  it.each(["//unknown.test", "https://unknown.test", "/login", "/api/bot/v1/health", "/admin/../login", null])("拒绝非工作台路径 %s", path => {
    expect(dashboardPath(path)).toBe("/home");
  });
});
