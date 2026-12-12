"use client";

import { useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { compareScores, type ComparisonMember, type ComparisonTrend } from "@/lib/battle-summary";

const colors = ["#bb471d", "#205b43", "#4b5296"];
const strokes = [undefined, "10 5", "3 5"];

type Props = {
  members: ComparisonMember[];
  trends: ComparisonTrend[];
  initialIds: number[];
  eventDate: string | null;
};

function difference(score: number | null, rank: number | null) {
  if (score === null || rank === null) return "暂无可比分差";
  if (score === 0 && rank === 0) return "同分并列";
  return `${score > 0 ? "+" : ""}${score} 分 · ${rank > 0 ? "领先" : "落后"} ${Math.abs(rank)} 名`;
}

export function MemberComparison({ members, trends, initialIds, eventDate }: Props) {
  const [metric, setMetric] = useState<"score" | "rank">("score");
  const [selected, setSelected] = useState(initialIds);
  const { summary, data } = useMemo(
    () => compareScores(selected, members, trends, eventDate),
    [selected, members, trends, eventDate]
  );
  const hasOverlap = data.some((item) => {
    const values = summary.map(({ id }) => item[`${metric}${id}`]).filter((v) => v !== undefined);
    return new Set(values).size < values.length;
  });

  return (
    <section className="panel comparison-panel">
      <div className="battle-comparison-head">
        <h2>{eventDate ?? "暂无战绩"}<small>分差与名次差均对比第一位成员</small></h2>
        <div className="metric-switch" aria-label="对比指标">
          <button type="button" aria-pressed={metric === "score"} className={metric === "score" ? "active" : ""} onClick={() => setMetric("score")}>分数趋势</button>
          <button type="button" aria-pressed={metric === "rank"} className={metric === "rank" ? "active" : ""} onClick={() => setMetric("rank")}>排名趋势</button>
        </div>
      </div>
      <div className="comparison-selects">
        {summary.map(({ id, row, scoreDelta, rankDelta }, index) => (
          <article key={index} style={{ borderColor: colors[index] }}>
            <label>
              <svg width="25" height="12" aria-hidden>
                <line x1="0" x2="25" y1="6" y2="6" stroke={colors[index]} strokeWidth="4" strokeDasharray={strokes[index]} />
              </svg>
              <select aria-label={`对比成员 ${index + 1}`} value={id} onChange={(event) => {
                const value = Number(event.target.value);
                // Picking an already selected member swaps places so they can be made the reference.
                setSelected(selected.map((existing, slot) => slot === index ? value : existing === value ? id : existing));
              }}>
                {members.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.displayName}
                  </option>
                ))}
              </select>
            </label>
            <div>
              <strong>{row ? `${row.score} 分 · 第 ${row.rank} 名` : "本期无记录"}</strong>
              <small>{index ? difference(scoreDelta, rankDelta) : "对比基准"}</small>
            </div>
          </article>
        ))}
      </div>
      {hasOverlap && <p className="battle-overlap">同一周数值相同的曲线会重叠，点按数据点可查看各人记录。</p>}
      {data.length ? <div className="compare-chart">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 20, right: 23, bottom: 5, left: -8 }}>
            <CartesianGrid strokeDasharray="3 5" stroke="rgba(86,76,58,.13)" />
            <XAxis dataKey="eventDate" minTickGap={24} tickFormatter={(value) => String(value).slice(5)} axisLine={false} tickLine={false} tick={{ fill: "#625c50", fontSize: 14 }} />
            <YAxis reversed={metric === "rank"} allowDecimals={false} domain={metric === "rank" ? [1, "dataMax + 2"] : [0, "auto"]} axisLine={false} tickLine={false} tick={{ fill: "#625c50", fontSize: 14 }} />
            <Tooltip itemSorter={() => 0} contentStyle={{ borderRadius: 10, border: "1px solid rgba(80,66,44,.15)", background: "#fffaf0", fontSize: 16 }} />
            {summary.map((member, index) => (
              <Line
                key={member.id} type="linear" dataKey={`${metric}${member.id}`} name={member.displayName}
                unit={metric === "score" ? " 分" : " 名"} stroke={colors[index]}
                strokeDasharray={strokes[index]} strokeWidth={4 - index * 0.5} isAnimationActive={false}
                dot={{ r: 7 - index * 2, strokeWidth: 1, stroke: "#fffaf0", fill: colors[index] }}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div> : <div className="compact-empty">所选成员还没有已发布的战绩。</div>}
    </section>
  );
}
