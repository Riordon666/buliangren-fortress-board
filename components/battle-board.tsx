"use client";

import { useRef, useState } from "react";
import { BarChart3, Crosshair, Flame, ListOrdered, Search, Trophy } from "lucide-react";
import { Avatar } from "@/components/avatar";
import { ScoreVisualizations } from "@/components/score-visualizations";
import { getHonorees, matchNickname, type BattleRow } from "@/lib/battle-summary";

type Props = {
  rows: BattleRow[];
  overview: { totalScore: number; participants: number; average: number; topScore: number };
  viewerId: number;
};

function RoundBadges({ rounds }: { rounds: number[] }) {
  if (!rounds.length) return <span className="muted">本期未排到</span>;
  return (
    <span className="round-badge-list">{rounds.map((round) => (
      <span key={round} className="round-badge">第 {round} 轮</span>
    ))}</span>
  );
}

export function BattleBoard({ rows, overview, viewerId }: Props) {
  const [search, setSearch] = useState("");
  const myRow = useRef<HTMLTableRowElement>(null);
  const me = rows.find((row) => row.userId === viewerId);
  const matched = rows.filter((row) => matchNickname(row.displayName, search));
  const { visible, moreLabel } = getHonorees(rows, 3);
  const scored = overview.participants > 0;
  const topCount = rows.filter((row) => row.rank === 1 && row.score > 0).length;

  function locateMe() {
    setSearch("");
    requestAnimationFrame(() => {
      myRow.current?.focus({ preventScroll: true });
      myRow.current?.scrollIntoView({ block: "center" });
    });
  }

  return (
    <>
      <section className="panel battle-strip" aria-label="本期速览">
        {me && <div className="battle-mine">
          <div><Avatar name={me.displayName} src={me.avatarUrl} size={36} /><strong>我的战绩</strong></div>
          <b>{me.score} 分</b>
          <strong>{scored ? `第 ${me.rank} 名` : "等待成绩"}</strong>
          {me.rounds.length > 3 ? <span>共 {me.rounds.length} 轮</span> : <RoundBadges rounds={me.rounds} />}
        </div>}
        <div className="battle-stats">
          <div className="stat-card"><span className="stat-icon"><Flame size={22} /></span><div><small>组织总分</small><strong>{overview.totalScore.toLocaleString("zh-CN")}</strong></div></div>
          <div><small>参战人数</small><strong>{overview.participants}<em> / {rows.length}</em></strong></div>
          <div><small>参战均分</small><strong>{overview.average}</strong></div>
          <div><small>最高分</small><strong>{scored ? overview.topScore : "—"}</strong></div>
        </div>
      </section>

      {scored ? <section className="battle-podium" aria-label="要塞三杰">
        <div className="battle-podium-title"><h2><Trophy size={22} />要塞三杰</h2>
          {moreLabel && <small>{moreLabel}</small>}
        </div>
        {visible.map((row) => (
          <article key={row.userId} className={row.rank === 1 ? "gold" : ""}>
            <span>#{row.rank}</span>
            <Avatar name={row.displayName} src={row.avatarUrl} size={34} />
            <strong>{row.displayName}</strong>
            <b>{row.score} 分</b>
          </article>
        ))}
      </section> : <p className="panel battle-wait">等待成绩 · 本期还没有成员得分，暂不评选要塞三杰。</p>}

      <div className={scored ? "score-workspace" : "score-workspace is-empty"}>
        <section className="panel score-table-panel" id="battle-table" aria-label="本期完整战绩">
          <div className="panel-heading"><h2>本期完整战绩</h2>
            <span className="record-count" role="status">{search.trim() ? `找到 ${matched.length} 人` : `共 ${rows.length} 人`}</span>
          </div>
          <div className="battle-tools">
            <label><Search size={18} /><input type="search" aria-label="搜索组员" placeholder="搜组员" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
            {me && <button type="button" onClick={locateMe}><Crosshair size={17} />定位我</button>}
            {scored && <a href="#battle-charts"><BarChart3 size={18} />看图表</a>}
          </div>
          <p className="battle-hint">{topCount > 1 && `${topCount} 人并列第一。 `}同分并列，发包先后以发包安排为准。</p>
          {matched.length ? <table className="score-table">
            <thead><tr><th>排名</th><th>组员</th><th>分数</th><th>发包轮次</th></tr></thead>
            <tbody>
              {matched.map((row) => (
                <tr key={row.userId} ref={row === me ? myRow : null} tabIndex={row === me ? -1 : undefined}
                  className={row === me ? "battle-self" : ""}>
                  <td><span className={row.rank <= 3 && row.score > 0 ? "battle-rank honor" : "battle-rank"}>{scored ? `#${row.rank}` : "—"}</span></td>
                  <td>
                    <span className="member-cell"><Avatar name={row.displayName} src={row.avatarUrl} size={33} />
                      <span><strong>{row.displayName}</strong>{row === me && <em>我</em>}
                        {row.note && <small>{row.note}</small>}
                      </span>
                    </span>
                  </td>
                  <td><strong className="score-value">{row.score}</strong></td>
                  <td><RoundBadges rounds={row.rounds} /></td>
                </tr>
              ))}
            </tbody>
          </table> : <div className="compact-empty">{rows.length ? "没有匹配的组员，请检查昵称。" : "本周没有组员记录。"}</div>}
        </section>
        {scored && <div id="battle-charts" className="battle-charts">
          <ScoreVisualizations rows={rows} />
          <a className="battle-return" href="#battle-table"><ListOrdered size={18} />返回完整战绩</a>
        </div>}
      </div>
    </>
  );
}
