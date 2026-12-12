"use server";

import { revalidatePath } from "next/cache";
import { requirePackageConfirmer } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { addDateDays, getShanghaiDate } from "@/lib/shanghai-date";
import { confirmReviewedPackageDay } from "@/lib/package-delivery";
import { PACKAGES_PER_DAY } from "@/lib/package-plan";

export async function markPackageSentAction(formData: FormData) {
  const user = await requirePackageConfirmer();
  const invalid = { error: "无法确认这份名单，请重新加载。" };
  const weekValue = formData.get("weekId");
  const dayValue = formData.get("dayIndex");
  const version = formData.get("reviewVersion");
  if (typeof weekValue !== "string" || !weekValue.trim() || typeof dayValue !== "string" || !dayValue.trim() ||
    typeof version !== "string" || version.length !== 43 + PACKAGES_PER_DAY * 44 ||
    !version.split(".").every((digest) => /^[\w-]{43}$/.test(digest))) return invalid;
  const weekId = Number(weekValue);
  const dayIndex = Number(dayValue);
  if (!Number.isSafeInteger(weekId) || weekId <= 0 || !Number.isInteger(dayIndex) || dayIndex < 0 || dayIndex > 7) return invalid;

  const database = getDb();
  const week = database.prepare("SELECT event_date AS eventDate, status FROM weeks WHERE id = ?")
    .get(weekId) as { eventDate: string; status: string } | undefined;
  if (!week || (week.status === "draft" && user.role !== "admin")) return invalid;
  if (addDateDays(week.eventDate, dayIndex) !== getShanghaiDate()) return { error: "仅能确认北京时间当天的名单。" };
  const result = confirmReviewedPackageDay(database, {
    weekId,
    dayIndex,
    version,
    mayConfirmDraft: user.role === "admin",
    markedBy: user.id
  });
  if (typeof result === "object") return result;
  // Refresh stale pages even when another confirmer has already frozen this day.
  revalidatePath("/packages");
  revalidatePath("/home");
  revalidatePath("/reports");
  return { error: result ? "" : "名单已确认或状态有变，请查看最新记录。" };
}
