"use client";

import { useActionState, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Gift, LoaderCircle } from "lucide-react";
import { markPackageSentAction } from "@/app/packages/actions";
import type { RosterDay } from "@/lib/daily";
import type { ScoreWeek } from "@/lib/types";

export function MarkPackageSentForm({ week, day, version }: {
  week: ScoreWeek;
  day: RosterDay;
  version: string;
}) {
  const router = useRouter();
  const confirmRef = useRef<HTMLDialogElement>(null);
  const [reloading, startReload] = useTransition();
  const [result, submit, pending] = useActionState(
    (_previous: { error: string } | null, data: FormData) => markPackageSentAction(data),
    null
  );

  if (result?.error) return (
    <div className="dispatch-error" role="alert">
      <span>{result.error}</span>
      <button className="secondary-button" disabled={reloading} onClick={() => startReload(() => router.refresh())}>
        {reloading ? "加载中…" : "加载最新名单"}
      </button>
    </div>
  );

  return (
    <div className="dispatch-action">
      <span>北京时间 23:30 自动确认</span>
      <button className="primary-button" type="button" disabled={pending || Boolean(result)} onClick={() => confirmRef.current?.showModal()}>
        {pending ? <><LoaderCircle className="spin" size={17} />正在确认</> :
          <><Gift size={17} />确认第 {day.dayIndex + 1} 天已发包 · {day.seats.length} 席</>}
      </button>
      <dialog ref={confirmRef} className="dispatch-dialog" aria-labelledby="dispatch-confirm-title">
        <h2 id="dispatch-confirm-title">核对今日发包名单</h2>
        <p>{week.title} · 第 {day.dayIndex + 1} 天 · {day.date}</p>
        <ol>{day.seats.map((seat) => <li key={seat.position}>
          <b>{seat.position}. {seat.displayName}</b><span>第 {seat.round} 轮</span>
        </li>)}</ol>
        <p>{week.status === "draft" && "当前是未发布的草稿周。"}请先在游戏内发放，确认后本批名单将永久冻结。</p>
        <form action={submit} onSubmit={() => confirmRef.current?.close()}>
          <input type="hidden" name="weekId" value={week.id} />
          <input type="hidden" name="dayIndex" value={day.dayIndex} />
          <input type="hidden" name="reviewVersion" value={version} />
          <button className="secondary-button" type="button" onClick={() => confirmRef.current?.close()}>返回</button>
          <button className="primary-button" disabled={pending} type="submit"><CheckCircle2 size={18} />确认已发包</button>
        </form>
      </dialog>
    </div>
  );
}
