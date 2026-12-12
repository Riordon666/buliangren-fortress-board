import { ACCESSORY_SERIES } from "@/lib/accessory-data";
import { AccessoryDatabase } from "@/components/accessory-database";

export const metadata = {
  title: "饰品强化与分解材料表",
  description: "查询火影忍者手游各系列饰品逐级强化消耗、分解材料与保护符返还，选择等级区间计算材料合计，支持导出查阅。"
};

export default async function AccessoriesPage({ searchParams }: { searchParams: Promise<{ series?: string; view?: string }> }) {
  const { series, view } = await searchParams;
  const initialSeries = ACCESSORY_SERIES.find(item => item.id === series)?.id ?? "cloud-trace";
  const magic = view === "magic";
  return <div className="public-data-page enhancement-page">
    <header className="public-page-hero enhancement-page-hero">
      <div><h1>{magic ? "按抗魔值反查" : "饰品强化与分解"}</h1></div>
    </header>
    <AccessoryDatabase key={initialSeries + String(magic)} initialSeries={initialSeries} magic={magic} />
  </div>;
}
