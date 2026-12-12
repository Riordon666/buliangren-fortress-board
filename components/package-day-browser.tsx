"use client";

import { useState, type KeyboardEvent } from "react";
import { Avatar } from "@/components/avatar";
import { MarkPackageSentForm } from "@/components/mark-package-sent-form";
import { dayStatus, initialDay, type RosterDay } from "@/lib/daily";
import { PACKAGES_PER_DAY } from "@/lib/package-plan";
import type { ScoreWeek } from "@/lib/types";

export function PackageDayBrowser({ week, days, today, date, userId, reviewVersion }: {
  week: ScoreWeek;
  days: RosterDay[];
  today: string;
  date?: string;
  userId: number;
  reviewVersion?: string;
}) {
  const [selectedIndex, setSelectedIndex] = useState(() => initialDay(days, today, date)?.dayIndex ?? 0);
  const day = days[selectedIndex];
  if (!day) return null;
  const isToday = day.date === today;
  const sent = Boolean(day.source && day.seats.length);

  function moveTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const rowLength = window.matchMedia("(max-width: 1080px)").matches ? 4 : 8;
    const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -rowLength, ArrowDown: rowLength };
    const next = event.key === "Home" ? 0 : event.key === "End" ? days.length - 1 :
      event.key in offsets ? (index + offsets[event.key] + days.length) % days.length : null;
    if (next == null) return;
    event.preventDefault();
    setSelectedIndex(next);
    document.getElementById(`dispatch-tab-${next}`)?.focus();
  }

  return (
    <section className="package-browser dispatch-board" id="package-days">
      <div className="package-day-tabs" role="tablist" aria-label="选择发包日期">
        {days.map((item) => {
          const active = item.dayIndex === day.dayIndex;
          const mine = item.seats.some((seat) => seat.userId === userId);
          return (
            <button key={item.date} type="button" role="tab" aria-selected={active}
              id={`dispatch-tab-${item.dayIndex}`} aria-controls="dispatch-list" tabIndex={active ? 0 : -1}
              aria-label={`第 ${item.dayIndex + 1} 天 · ${item.date} ${item.weekday} · ${dayStatus(item, today)}${mine ? " · 有我的包" : ""}`}
              className={`package-day-tab${active ? " active" : ""}${item.date === today ? " today" : ""}`}
              onKeyDown={(event) => moveTab(event, item.dayIndex)}
              onClick={() => setSelectedIndex(item.dayIndex)}>
              <strong>{item.date === today ? "今天" : item.weekday.replace("星期", "周")}{mine && <i aria-label="有我的包" />}</strong>
              <span>{item.date.slice(5).replace("-", "/")}</span>
              <small>{!item.seats.length ? "无名单" : item.source === "automatic" ? "自动确认" :
                item.source === "manual" ? "手动确认" : item.date > today ? "计划" : "未确认"}</small>
            </button>
          );
        })}
      </div>
      <article className="panel package-day-card dispatch-list" id="dispatch-list" role="tabpanel" tabIndex={0}
        aria-labelledby={`dispatch-tab-${day.dayIndex}`}>
        <div className="dispatch-heading" aria-live="polite">
          <h2>{isToday ? "今日发包" : day.date.slice(5).replace("-", "/") + " " + day.weekday.replace("星期", "周")}<small>第 {day.dayIndex + 1} 天</small></h2>
          <b className={sent ? "sent" : ""}>{dayStatus(day, today)}</b>
        </div>
        {day.seats.length ? (
          <div className="dispatch-seats" aria-label={`${day.date} 发包名单`}>
            {Array.from({ length: PACKAGES_PER_DAY }, (_, i) => {
              const seat = day.seats.find((item) => item.position === i + 1);
              const mine = seat?.userId === userId;
              return seat ? (
                <article key={i} className={`today-package-seat package-member${mine ? " is-mine" : ""}`}>
                  <span className="dispatch-position">{seat.position}</span>
                  <Avatar name={seat.displayName} src={seat.avatarUrl} size={48} />
                  <strong>{seat.displayName}{mine && <em>我</em>}</strong>
                  <div><span>第 {seat.round} 轮</span><small>#{seat.rank} · {seat.score} 分</small></div>
                </article>
              ) : (
                <article key={i} className="today-package-seat package-member empty-slot">
                  <span className="dispatch-position">{i + 1}</span><strong>空位</strong>
                </article>
              );
            })}
          </div>
        ) : <p className="dispatch-notice">{day.source ? "这一天的冻结名单为空。" : "这一天没有排到符合条件的组员。"}</p>}
        {isToday && !sent && day.seats.length > 0 && reviewVersion ? (
          <MarkPackageSentForm key={reviewVersion} week={week} day={day} version={reviewVersion} />
        ) : day.seats.length > 0 && (
          <p className="dispatch-notice">{day.source === "automatic" ? "已到 23:30，系统自动确认。实际发放情况以游戏为准。" :
            day.source === "manual" ? `${day.markedByName || "发包负责人"}已确认发包，名单已冻结。` :
            isToday ? "负责人可在游戏内发放后确认，23:30 未操作将自动确认。" :
            day.date < today ? "当天没有确认记录，仅显示排期。" : "这是预计名单，以发包当日安排为准。"}</p>
        )}
      </article>
    </section>
  );
}
