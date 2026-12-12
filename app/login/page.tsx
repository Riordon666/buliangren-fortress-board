import Link from "next/link";
import { ShinobiMark } from "@/components/shinobi-mark";
import { ArrowLeft, Database, Leaf, LockKeyhole, ScrollText } from "lucide-react";
import { getSessionUser } from "@/lib/auth";
import { dashboardPath, withReturnPath } from "@/lib/return-path";
import { LoginForm } from "./login-form";

export const metadata = { title: "组员登录" };
export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{next?: string; changed?: string}> }) {
  const params = await searchParams;
  const next = dashboardPath(params.next);
  const user = await getSessionUser();
  const authenticatedDestination = user
    ? user.accountType !== "guest" && user.mustChangePassword
      ? withReturnPath("/profile?required=1", next)
      : next
    : undefined;

  return (
    <main className="login-page">
      <nav className="login-public-links" aria-label="公开页面入口">
        <Link href="/" className="login-public-link"><ArrowLeft size={18} />返回公开首页</Link>
        <Link href="/accessories" className="login-public-link"><Database size={18} />饰品资料</Link>
      </nav>
      <div className="login-ambient" />
      <section className="login-story">
        <div className="story-kicker"><Leaf size={16} /> 3767区 · 2组 · 不良人内部</div>
        <h1><span>让每一分战绩</span><em>都有迹可循</em></h1>
        <p>记录每周要塞争夺，凝聚每一位组员的贡献。</p>
        <div className="story-points">
          <span><ScrollText size={17} /> 历史战绩完整留存</span>
          <span><LockKeyhole size={17} /> 组员数据安全守护</span>
        </div>
      </section>

      <section className="login-card-wrap">
        <div className="login-card">
          <div className="card-seal"><ShinobiMark size={34} /></div>
          <div className="login-heading">
            <h2>欢迎归队</h2>
            <p>{params.changed === "1" ? "密码已更新，请使用新密码登录。" : "使用组员或共享游客账号登录"}</p>
          </div>
          <LoginForm authenticatedDestination={authenticatedDestination} next={next} />
        </div>
        <p className="login-footer">不良人要塞战报 · 授权账号内部入口</p>
      </section>
    </main>
  );
}
