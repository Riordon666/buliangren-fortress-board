import { DashboardShell } from "@/components/dashboard-shell";
import { requireUser } from "@/lib/auth";
import { getActivePackageWeeks, getPackageDayStatuses, getPackageSchedule, getShanghaiDate } from "@/lib/data";

export const dynamic = "force-dynamic";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  let packageAlert = false;
  if (user.accountType === "member") {
    const today = getShanghaiDate();
    for (const week of getActivePackageWeeks(today)) {
      const plan = getPackageSchedule(week.id);
      const todayPlan = plan.days.find((day) => day.date === today);
      const sent = todayPlan && getPackageDayStatuses(week.id).some((status) => status.dayIndex === todayPlan.dayIndex);
      if (todayPlan?.assignments.some((assignment) => assignment.member.userId === user.id) && !sent) packageAlert = true;
    }
  }
  return <DashboardShell user={user} packageAlert={packageAlert}>{children}</DashboardShell>;
}
