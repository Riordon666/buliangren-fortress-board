"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { ChevronDown, Search } from "lucide-react";
import { saveScoresAction } from "@/app/admin/actions";
import { Avatar } from "@/components/avatar";
import type { SaveResult } from "@/lib/admin-settlement";
import type { ScoreRow, ScoreWeek } from "@/lib/types";

type EditRow = Pick<ScoreRow, "userId" | "displayName" | "avatarUrl" | "score" | "rank" |
  "packageDeductionTotal" | "packageDeductions" | "packageDeductionPending"> & { rounds: number[]; active: boolean };
type Draft = { score: string; adjustment: string; original: number; total: number };
const changedScore = (draft: Draft) => draft.score !== String(draft.original);
const changedAmount = (draft: Draft) => draft.adjustment !== "0";
const signed = (n: number) => n > 0 ? `+${n}` : String(n);

export function ScoreEditor({ week, rows, requestId }: { week: ScoreWeek; rows: EditRow[]; requestId: string }) {
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<number | null>(null);
  const [drafts, setDrafts] = useState<Record<number, Draft>>({});
  const [result, setResult] = useState<SaveResult>({});
  const [pending, start] = useTransition();
  const [onlyEdits, setOnlyEdits] = useState(false);
  const receipt = useRef<HTMLDivElement>(null);
  const activeRow = useRef<HTMLElement>(null);
  useEffect(() => {
    if (expanded !== null) activeRow.current?.scrollIntoView({ block: "nearest" });
  }, [expanded]);
  useEffect(() => {
    if (result.error || result.success) receipt.current?.scrollIntoView({ block: "nearest" });
  }, [result]);
  const changed = Object.keys(drafts).map(Number);
  const visible = rows.filter(row => (!onlyEdits || drafts[row.userId]) &&
    row.displayName.normalize("NFKC").toLowerCase().includes(query.trim().normalize("NFKC").toLowerCase()));

  function save(ids: number[]) {
    if (!ids.length || pending) return;
    const form = new FormData();
    form.set("weekId", String(week.id));
    form.set("weekStatus", week.status);
    form.set("deductionRequestId", requestId);
    for (const id of ids) {
      const draft = drafts[id];
      if (!draft) continue;
      if (changedScore(draft)) {
        form.set(`original_${id}`, String(draft.original));
        form.set(`score_${id}`, draft.score);
      }
      if (changedAmount(draft)) {
        form.set(`total_${id}`, String(draft.total));
        form.set(`deduction_add_${id}`, draft.adjustment);
      }
    }
    setResult({});
    start(async () => {
      try {
        const response = await saveScoresAction(form);
        setResult(response);
        if (response.success) {
          setDrafts(previous => {
            const next = { ...previous };
            for (const id of ids) delete next[id];
            return next;
          });
          setOnlyEdits(false);
        }
      } catch {
        setResult({ error: "网络中断，请先刷新查看实际结果，勿重复提交。" });
      }
    });
  }

  return <section className="panel aw-editor score-editor-panel">
    <div className="aw-editor-info">
      <div className="aw-wide">
        <h2>分数与扣包</h2>
        <p>输入正数增加、负数减少，0 不调整。首轮不扣，明天起重排，不改今天和已发名单。</p>
      </div>
      <strong className="aw-wide">{week.eventDate} · {rows.length} 人</strong>
      <span className="aw-narrow">点开组员改分 · 扣包明天起生效，首轮不扣</span>
    </div>
    <div className="aw-editor-toolbar">
      <label className="search-box"><Search size={17} /><input aria-label="搜索组员" value={query} placeholder="搜索组员" onChange={e => setQuery(e.target.value)} /></label>
      <button type="button" className="text-button" aria-pressed={onlyEdits} disabled={!changed.length && !onlyEdits}
        onClick={() => { setOnlyEdits(!onlyEdits); setQuery(""); }}>
        {onlyEdits ? "查看全部" : `已改 ${changed.length} 人`}
      </button>
      <button type="button" className="primary-button aw-all" disabled={!changed.length || pending}
        onClick={() => save(changed)}>{pending ? "保存中…" : "保存所有改动"}</button>
    </div>
    {(result.error || result.success) && <div ref={receipt} className={`aw-receipt ${result.error ? "error" : ""}`} role="status">
      <strong>{result.error || result.success}</strong>
      {result.adjustments?.map(item => <p key={item.userId}>{item.name} · 申请 {signed(item.requested)}，实际 {signed(item.applied)}，累计 {item.total} 次
        {item.applied !== item.requested ? "（仅可减少未执行次数）" : ""}</p>)}
      {result.error && <button className="text-button" type="button" onClick={() => window.location.reload()}>放弃未保存改动并刷新</button>}
    </div>}
    <div className="aw-score-grid">
      <div className="aw-labels"><span>组员 · 排名</span><span>发包轮次</span><span>分数</span><span>累计 / 调整扣包</span></div>
      {visible.map(row => {
        const id = row.userId;
        const open = id === expanded;
        const draft: Draft = drafts[id] ?? {
          original: row.score, score: String(row.score), adjustment: "0", total: row.packageDeductionTotal
        };
        function edit(field: "score" | "adjustment", value: string) {
          const updated = { ...draft, [field]: value };
          setDrafts(previous => {
            const next = { ...previous };
            if (!changedScore(updated) && !changedAmount(updated)) delete next[id];
            else next[id] = updated;
            return next;
          });
          setResult({});
        }
        const name = <><Avatar name={row.displayName} src={row.avatarUrl} size={36} />
          <span><strong>{row.displayName}</strong><small>#{row.rank} · {row.score} 分{drafts[id] && " · 未保存"}</small></span></>;
        return <article key={id} ref={open ? activeRow : null} className={`aw-score-row${open ? " is-open" : ""}${drafts[id] ? " is-dirty" : ""}`}>
          <div className="aw-identity aw-wide">{name}</div>
          <button type="button" className="aw-identity aw-narrow" aria-expanded={open} onClick={() => setExpanded(open ? null : id)}>
            {name}<small>累计 {row.packageDeductionTotal} 次</small><ChevronDown size={18} /></button>
          <div className="aw-rounds">{row.rounds.length
            ? row.rounds.map(round => <span key={round}>第 {round} 轮</span>) : "暂未排到"}</div>
          <label className="aw-score-cell"><span className="aw-narrow">分数</span>
            <input type="number" name={`score_${id}`} required min={0} max={99999} inputMode="numeric" className="score-input"
              disabled={pending} value={draft.score} aria-label={`${row.displayName}分数`} onChange={e => edit("score", e.target.value)} />
          </label>
          <div className="aw-deduction-cell">
            <span><b>累计 {row.packageDeductionTotal} 次</b><small>本周登记 {row.packageDeductions} 次{row.packageDeductionPending > 0 && ` · 待分配 ${row.packageDeductionPending}`}</small></span>
            {!row.active ? <small>已停用</small> : <span className="aw-stepper"><button type="button" disabled={pending || Number(draft.adjustment) <= -99} aria-label={`${row.displayName}减少一次扣包`} onClick={() => edit("adjustment", String(Number(draft.adjustment) - 1))}>−</button>
              <input className="deduction-input" type="number" name={`deduction_add_${id}`} min={-99} max={99} required
                disabled={pending} aria-label={`${row.displayName}调整扣包次数，负数为减少`} value={draft.adjustment} onChange={e => edit("adjustment", e.target.value)} />
              <button type="button" disabled={pending || Number(draft.adjustment) >= 99} aria-label={`${row.displayName}增加一次扣包`} onClick={() => edit("adjustment", String(Number(draft.adjustment) + 1))}>+</button>
            </span>}
          </div>
          <button type="button" className="primary-button aw-narrow aw-save-person" disabled={pending || !drafts[id]} onClick={() => save([id])}>
            {pending ? "保存中…" : `保存 ${row.displayName} 的改动`}</button>
        </article>;
      })}
      {!visible.length && <div className="empty-inline">没有符合条件的组员。</div>}
    </div>
  </section>;
}
