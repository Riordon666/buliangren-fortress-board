"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { BarChart3, LoaderCircle } from "lucide-react";
import type { TrendPoint } from "@/lib/types";
import type { ComparisonMember, ComparisonTrend } from "@/lib/battle-summary";

const HistoryChart = dynamic(
  () => import("@/components/member-history-chart").then((module) => module.MemberHistoryChart),
  { ssr: false, loading: () => <ChartLoading /> }
);
const ComparisonChart = dynamic(
  () => import("@/components/member-comparison").then((module) => module.MemberComparison),
  { ssr: false, loading: () => <ChartLoading /> }
);

function ChartLoading() {
  return <div className="deferred-chart-loading"><LoaderCircle className="spin" size={19} /> 正在载入图表</div>;
}

function DeferredViewport({ children, minHeight }: { children: React.ReactNode; minHeight: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const element = ref.current;
    if (!element || !("IntersectionObserver" in window)) {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: "500px 0px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={ref} className="deferred-chart" style={{ minHeight }}>
      {visible ? children : <div className="deferred-chart-placeholder"><BarChart3 size={22} /><span>图表将在接近可视区域时载入</span></div>}
    </div>
  );
}

export function DeferredMemberHistoryChart({ trend }: { trend: TrendPoint[] }) {
  return <DeferredViewport minHeight={290}><HistoryChart trend={trend} /></DeferredViewport>;
}

export function DeferredMemberComparison({
  members,
  trends,
  initialIds,
  eventDate
}: {
  members: ComparisonMember[];
  trends: ComparisonTrend[];
  initialIds: number[];
  eventDate: string | null;
}) {
  return <DeferredViewport minHeight={430}><ComparisonChart members={members} trends={trends} initialIds={initialIds} eventDate={eventDate} /></DeferredViewport>;
}
