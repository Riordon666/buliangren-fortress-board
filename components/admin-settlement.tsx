"use client";

import Link from "next/link";
import { useActionState, useRef, useState, useTransition } from "react";
import { Download, FileSpreadsheet, RotateCcw, Upload } from "lucide-react";
import { importScoresAction, undoImportAction, type ImportState } from "@/app/admin/actions";
import type { ScoreWeek } from "@/lib/types";

export function ScoreImportForm({ week }: { week: ScoreWeek }) {
  const [state, setState] = useState<ImportState>({});
  const [pending, start] = useTransition();
  const [fileName, setFileName] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const { preview } = state;
  const published = week.status === "published";
  const overwrite = published || (preview?.before || 0) > 0;
  const reset = preview?.rows.filter(row => row.before > 0 && row.after === 0) || [];

  return (
    <form className="score-import-form" onSubmit={event => {
      event.preventDefault();
      if (pending) return;
      const data = new FormData(event.currentTarget);
      if (preview) data.set("approvedPreview", preview.fingerprint);
      start(async () => {
        try {
          const result = await importScoresAction({}, data);
          if (result.success) {
            if (file.current) file.current.value = "";
            setFileName("");
          }
          setState(result);
        } catch {
          setState({ error: "连接已中断，请先查看导入记录，确认结果后再试。" });
        }
      });
    }}>
      <input type="hidden" name="weekId" value={week.id} />
      <div className={`aw-target ${published ? "published" : ""}`}>
        <FileSpreadsheet size={24} />
        <div><strong>{week.eventDate} · {published ? "已发布" : "草稿"}</strong><span>{week.title}</span></div>
      </div>
      <label className="spreadsheet-picker">
        <Upload size={18} />
        <span><strong>{fileName || "选择积分表"}</strong><small>标准 .xlsx 文件 · 最大 1 MB</small></span>
        <input name="scoreFile" ref={file} type="file" disabled={pending} required aria-label="选择积分表"
          accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          onChange={event => {
            setFileName(event.currentTarget.files?.[0]?.name || "");
            setState({});
          }} />
      </label>
      {preview && <div className="aw-preview">
        <div className="aw-stats">
          <span>名单匹配<b>{preview.rows.length} 人</b></span>
          <span>分数变动<b>{preview.changed} 人</b></span>
          <span>总分<b>{preview.before} → {preview.after}</b></span>
        </div>
        <p>明确填 0：{preview.rows.filter(row => row.after === 0).length} 人 · 归零 {reset.length} 人{reset.length > 0 && `：${reset.map(row => row.name).join("、")}`}</p>
        <details>
          <summary>核对整份名单与分数</summary>
          <div className="aw-diffs">{preview.rows.map(row => (
            <div key={row.userId}><span>{row.name}</span><b className={row.after !== row.before ? "aw-changed" : ""}>{row.before} → {row.after}</b></div>
          ))}</div>
        </details>
        {!preview.changed ? <p>分数一致，无需重复导入。</p> : overwrite && (
          <label className="aw-checkbox"><input type="checkbox" name="confirmOverwrite" value="yes" required />
            我已核对日期，确认覆盖 {week.eventDate} {published ? "已发布的战绩" : "草稿中的战绩"}。</label>
        )}
      </div>}
      <div role="status">
        {state.error && <div className="form-message error">{state.error}</div>}
        {state.success && <div className="form-message success">{state.success}</div>}
      </div>
      <div className="import-actions">
        {preview ? <button type="button" disabled={pending} className="secondary-button" onClick={() => setState({})}>返回选表</button>
          : <a className="secondary-button" href="/assets/buliangren-score-import-template.xlsx" download><Download size={16} />下载标准模板</a>}
        <button type="submit" className="primary-button" disabled={pending || preview?.changed === 0 || !fileName}>
          {pending ? "处理中…" : !preview ? "预览导入" : `${published ? "覆盖" : "导入"} ${week.eventDate} ${published ? "已发布战绩" : "草稿"}`}
        </button>
      </div>
      {state.success && <Link className="aw-record-link" href={`/admin?tab=logs&week=${week.id}`}>查看导入记录与撤回条件 →</Link>}
    </form>
  );
}

export function UndoImportForm({ week, batchId, count, eligible }: { week: ScoreWeek; batchId: number; count: number; eligible: boolean }) {
  const [state, action, pending] = useActionState(undoImportAction, {});
  if (state.success) return <div role="status" className="form-message success">{state.success}</div>;
  if (!eligible) return <p>已撤回、已锁定或名单、分数、发包状态已有变化，禁止覆盖后续数据。</p>;
  return <form className="aw-undo" action={action}>
    <input type="hidden" name="weekId" value={week.id} />
    <input type="hidden" name="batchId" value={batchId} />
    <label className="aw-checkbox">
      <input type="checkbox" name="confirmUndo" value="yes" required />
      已核对 {week.eventDate} 的 {count} 人分数，将恢复至导入前，保留已发名单和扣包。
    </label>
    {state.error && <div role="alert" className="form-message error">{state.error}</div>}
    <button type="submit" className="secondary-button" disabled={pending}>
      <RotateCcw size={16}/>{pending ? "正在撤回…" : `撤回导入 #${batchId}`}
    </button>
  </form>;
}
