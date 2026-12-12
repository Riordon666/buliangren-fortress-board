"use client";

import { useMemo } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  PolarAngleAxis,
  PolarGrid,
  PolarRadiusAxis,
  Radar,
  RadarChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from "recharts";
import type { BattleRow } from "@/lib/battle-summary";
import { FIRST_ROUND_MIN_SCORE, LATER_ROUND_MIN_SCORE } from "@/lib/package-plan";

const colors = ["#df642f", "#f0a64c", "#d3b169", "#638667", "#416955", "#2f5144", "#8c6650", "#b77b47", "#6f7e5e"];

function ChartTooltip({ active, payload, label }: {
  active?: boolean;
  payload?: Array<{ name?: string; value?: number; payload?: { name?: string } }>;
  label?: string | number;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="chart-tooltip">
      <strong>{payload[0]?.payload?.name || label}</strong>
      {payload.map((item, index) => (
        <span key={`${item.name}-${index}`}>{item.name || "分数"}：{item.value}</span>
      ))}
    </div>
  );
}

export function SupplementalChart({ rows, view }: {
  rows: BattleRow[];
  view: "line" | "pie" | "distribution" | "radar";
}) {
  const data = useMemo(() => {
    const lineData = rows.map((row) => ({
      name: row.displayName,
      rank: row.rank,
      score: row.score
    }));
    const leaders = rows.slice(0, 8).filter((row) => row.score > 0).map((row) => ({ name: row.displayName, value: row.score }));
    const rest = rows.slice(8).reduce((sum, row) => sum + row.score, 0);
    const pieData = rest > 0 ? [...leaders, { name: "其他组员", value: rest }] : leaders;
    const ranges = [
      { name: "0分", count: rows.filter((row) => row.score === 0).length, fill: "#8b8272" },
      { name: "1–39", count: rows.filter((row) => row.score > 0 && row.score < FIRST_ROUND_MIN_SCORE).length, fill: "#799078" },
      { name: "40–59", count: rows.filter((row) => row.score >= FIRST_ROUND_MIN_SCORE && row.score < LATER_ROUND_MIN_SCORE).length, fill: "#4f7a60" },
      { name: "60–99", count: rows.filter((row) => row.score >= LATER_ROUND_MIN_SCORE && row.score < 100).length, fill: "#e09644" },
      { name: "100+", count: rows.filter((row) => row.score >= 100).length, fill: "#dd642a" }
    ];
    const total = Math.max(rows.length, 1);
    const active = rows.filter((row) => row.score > 0);
    const activeCount = Math.max(active.length, 1);
    const average = active.reduce((sum, row) => sum + row.score, 0) / activeCount;
    const radarData = [
      { metric: "参战率", value: Math.round(active.length / total * 100) },
      { metric: "40分达成", value: Math.round(rows.filter((row) => row.score >= FIRST_ROUND_MIN_SCORE).length / total * 100) },
      { metric: "60分达成", value: Math.round(rows.filter((row) => row.score >= LATER_ROUND_MIN_SCORE).length / total * 100) },
      { metric: "100分达成", value: Math.round(rows.filter((row) => row.score >= 100).length / total * 100) },
      { metric: "中坚厚度", value: Math.round(active.filter((row) => row.score >= average).length / activeCount * 100) },
      { metric: "排包覆盖", value: Math.round(rows.filter((row) => row.rounds.length).length / total * 100) }
    ];
    return { lineData, pieData, ranges, radarData };
  }, [rows]);

  return (
    <>
      {view === "line" && (
        <>
          <div className="chart-note"><strong>分数梯度</strong><span>观察头部与中坚成员之间的分差是否平滑</span></div>
          <ResponsiveContainer width="100%" height={390}>
            <LineChart data={data.lineData} margin={{ top: 18, right: 24, bottom: 16, left: 4 }}>
              <CartesianGrid strokeDasharray="4 5" stroke="rgba(86,76,58,.13)" />
              <XAxis dataKey="rank" tickFormatter={(value) => `#${value}`} tick={{ fill: "#766c5c", fontSize: 14 }} axisLine={false} tickLine={false} minTickGap={25} />
              <YAxis tick={{ fill: "#766c5c", fontSize: 14 }} axisLine={false} tickLine={false} />
              <Tooltip content={<ChartTooltip />} />
              <Line type="monotone" dataKey="score" name="分数" stroke="#d85f29" strokeWidth={3} dot={{ r: 3, fill: "#fff7e8", strokeWidth: 2 }} activeDot={{ r: 6 }} />
            </LineChart>
          </ResponsiveContainer>
        </>
      )}

      {view === "pie" && (
        <div className="pie-layout">
          <ResponsiveContainer width="100%" height={410}>
            <PieChart>
              <Pie data={data.pieData} dataKey="value" nameKey="name" innerRadius="45%" outerRadius="70%" paddingAngle={2} stroke="transparent">
                {data.pieData.map((entry, index) => <Cell key={entry.name} fill={colors[index % colors.length]} />)}
              </Pie>
              <Tooltip content={<ChartTooltip />} />
            </PieChart>
          </ResponsiveContainer>
          <div className="pie-center"><strong>贡献</strong><span>构成</span></div>
          <div className="chart-legend">
            {data.pieData.map((entry, index) => (
              <span key={entry.name}><i style={{ background: colors[index % colors.length] }} />{entry.name}<b>{entry.value}</b></span>
            ))}
          </div>
        </div>
      )}

      {view === "distribution" && (
        <>
          <div className="chart-note"><strong>成员分层</strong><span>快速定位未参战、成长层、中坚层与核心输出</span></div>
          <ResponsiveContainer width="100%" height={390}>
            <BarChart data={data.ranges} margin={{ top: 28, right: 4, bottom: 8, left: 0 }}>
              <CartesianGrid strokeDasharray="4 5" vertical={false} stroke="rgba(86,76,58,.13)" />
              <XAxis dataKey="name" axisLine={false} tickLine={false} interval={0} tick={{ fill: "#4b453d", fontSize: 14 }} />
              <YAxis allowDecimals={false} width={32} axisLine={false} tickLine={false} tick={{ fill: "#766c5c", fontSize: 14 }} />
              <Tooltip content={<ChartTooltip />} cursor={{ fill: "rgba(230,119,50,.05)" }} />
              <Bar dataKey="count" name="人数" radius={[10, 10, 2, 2]} maxBarSize={72}>
                {data.ranges.map((entry) => <Cell key={entry.name} fill={entry.fill} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </>
      )}

      {view === "radar" && (
        <div className="radar-layout">
          <ResponsiveContainer width="100%" height={430}>
            <RadarChart data={data.radarData} outerRadius="60%">
              <PolarGrid stroke="rgba(76,91,67,.22)" />
              <PolarAngleAxis dataKey="metric" tick={{ fill: "#3e493b", fontSize: 14, fontWeight: 600 }} />
              <PolarRadiusAxis domain={[0, 100]} tick={false} axisLine={false} />
              <Radar name="达成率" dataKey="value" stroke="#d9662f" fill="#df642f" fillOpacity={0.28} strokeWidth={2.5} />
              <Tooltip content={<ChartTooltip />} />
            </RadarChart>
          </ResponsiveContainer>
          <div className="radar-explain">
            <h3>组织战力画像</h3>
            <p>中坚厚度指不低于参战均分的人数占参战成员的比例；排包覆盖指已排入本期名单的成员占比。</p>
            <div className="radar-metrics">
              {data.radarData.map((item) => <span key={item.metric}><b>{item.value}%</b>{item.metric}</span>)}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
