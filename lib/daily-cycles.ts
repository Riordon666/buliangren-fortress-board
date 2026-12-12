import { getActivePackageWeeks, getPackageDayStatuses, getPackageSchedule } from "@/lib/data";
import { rosterDay } from "@/lib/daily";
import type { ScoreWeek } from "@/lib/types";

// A published Saturday can close last week's rotation and open a new one.
// Reuse the page's already-loaded rotation rather than fetching it again.
export function getDailyCycles(today: string, selected: ScoreWeek, selectedDays: ReturnType<typeof rosterDay>[]) {
  return getActivePackageWeeks(today).flatMap((week) => {
    if (week.id === selected.id) {
      const day = selectedDays.find((item) => item.date === today);
      return day ? [{ week, day }] : [];
    }
    const day = getPackageSchedule(week.id).days.find((item) => item.date === today);
    if (!day) return [];
    const status = getPackageDayStatuses(week.id).find((item) => item.dayIndex === day.dayIndex);
    return [{ week, day: rosterDay(day, status) }];
  });
}
