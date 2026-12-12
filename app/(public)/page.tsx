import Link from "next/link";
import { ArrowRight, BookOpenText, Database, Flame, Newspaper, Search } from "lucide-react";
import { ACCESSORY_SERIES, ACCESSORY_SLOTS } from "@/lib/accessory-data";

export const metadata = { title: "火影手游资料库" };

export default function PublicHomePage() {
  const latestSeries = ACCESSORY_SERIES.slice(-4).reverse();
  return (
    <div className="public-home">
      <section className="public-hero">
        <div className="public-hero-copy">
          <span className="public-kicker"><Flame size={17} /> 3767 区 · 不良人</span>
          <h1>火影手游资料库</h1>
          <div className="public-nindo">你的忍道，从这里出发。</div>
          <p>选一件饰品，算清强化消耗和分解返还。</p>
          <div className="public-hero-actions">
            <Link href="/accessories" className="primary-button"><Search size={19} />查询强化与分解</Link>
          </div>
        </div>
        <aside className="public-hero-card" aria-label="快速查询">
          <header><strong>高阶饰品速查</strong></header>
          <div className="hero-series-list">
            {latestSeries.map((series) => (
              <Link href={`/accessories?series=${series.id}`} key={series.id}>
                <b>{series.name}</b><small>{series.equipLevel} 级</small><em>最高 +{series.maxEnhance}</em>
              </Link>
            ))}
          </div>
          <Link href="/accessories">全部 {ACCESSORY_SERIES.length} 个系列 <ArrowRight size={17} /></Link>
        </aside>
      </section>
      <section className="archive-tools" aria-label="常用工具">
        <Link href="/accessories?view=magic"><Database /><span><b>按抗魔值反查</b><small>匹配饰品系列与穿戴等级</small></span><ArrowRight /></Link>
        <Link href="/accessories#enhancement-table-title"><BookOpenText /><span><b>逐级材料表</b><small>{ACCESSORY_SLOTS.length} 个部位 · 查看或导出材料数据</small></span><ArrowRight /></Link>
        <Link href="/news"><Newspaper /><span><b>木叶快报</b><small>浏览本周活动前瞻</small></span><ArrowRight /></Link>
      </section>
      <section className="series-atlas public-panel" aria-label="穿戴等级速选">
        <header><h2>按穿戴等级查表</h2><span>选择系列，直接查看强化材料</span></header>
        <div>{ACCESSORY_SERIES.map(item => (
          <Link key={item.id} href={`/accessories?series=${item.id}`} prefetch={false}>
            <b>{item.name}</b><span>{item.equipLevel} 级</span>
          </Link>
        ))}</div>
      </section>
    </div>
  );
}
