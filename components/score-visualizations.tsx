"use client";

import { memo, useState } from "react";
import dynamic from "next/dynamic";
import type { BattleRow } from "@/lib/battle-summary";
import { BarChart3, ChartNoAxesCombined, ChartPie, RadarIcon, Rows3 } from "lucide-react";

type View = "bar" | "line" | "pie" | "distribution" | "radar";

const SupplementalChart = dynamic(
  () => import("@/components/supplemental-chart").then((module) => module.SupplementalChart),
  { ssr: false, loading: () => <div className="compact-empty">正在载入图表…</div> }
);

const tabs: Array<{ id: View; label: string; icon: typeof BarChart3 }> = [
  { id: "bar", label: "横向柱状", icon: BarChart3 },
  { id: "line", label: "分数梯度", icon: ChartNoAxesCombined },
  { id: "pie", label: "贡献占比", icon: ChartPie },
  { id: "distribution", label: "分数分布", icon: Rows3 },
  { id: "radar", label: "组织雷达", icon: RadarIcon }
];

export const ScoreVisualizations = memo(function ScoreVisualizations({ rows }: { rows: BattleRow[] }) {
  const [view, setView] = useState<View>("bar");

  return (
    <section className="panel visualization-panel">
      <div className="panel-heading chart-heading">
        <h2>战绩可视化</h2>
        <div className="chart-tabs" role="tablist" aria-label="选择图表类型">
          {tabs.map((tab, index) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`battle-tab-${tab.id}`}
                aria-controls="battle-view"
                tabIndex={view === tab.id ? 0 : -1}
                aria-selected={view === tab.id}
                className={view === tab.id ? "active" : ""}
                onClick={() => setView(tab.id)}
                onKeyDown={(event) => {
                  const target = ({
                    ArrowLeft: (index + tabs.length - 1) % tabs.length,
                    ArrowRight: (index + 1) % tabs.length,
                    Home: 0, End: tabs.length - 1
                  } as Record<string, number>)[event.key];
                  if (!Number.isInteger(target)) return;
                  event.preventDefault();
                  setView(tabs[target].id);
                  document.getElementById(`battle-tab-${tabs[target].id}`)?.focus();
                }}
              >
                <Icon size={16} /> {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      <div id="battle-view" role="tabpanel" aria-labelledby={`battle-tab-${view}`} className={`chart-stage chart-${view}`}>
        {view === "bar" && (
          <ol className="battle-bars" aria-label="全员分数柱状图">
            {rows.map((row) => <li key={row.userId}>
              <span>{row.displayName}</span>
              <div><i aria-hidden style={{
                width: `${100 * row.score / Math.max(1, rows[0].score)}%`,
                backgroundColor: row.rank <= 3 ? ["#cf5b26", "#e49a39", "#c69d43"][row.rank - 1] : "#52735b"
              }} /><b className="bar-score-label">{row.score}</b></div>
            </li>)}
          </ol>
        )}

        {view !== "bar" && <SupplementalChart rows={rows} view={view} />}
      </div>
    </section>
  );
});
