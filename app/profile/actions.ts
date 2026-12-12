"use server";

import fs from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import sharp from "sharp";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { destroyCurrentSession, requireUser, revokeUserSessions, writeAuditLog } from "@/lib/auth";
import { withReturnPath } from "@/lib/return-path";
import { getDb } from "@/lib/db";
import { hashPassword, verifyPassword } from "@/lib/password";
import { uploadDirectory } from "@/lib/storage-paths";

export type FormState = { error?: string; success?: string };

const passwordSchema = z.object({
  currentPassword: z.string().min(1, "请输入当前密码。"),
  newPassword: z.string().min(8, "新密码至少需要8位。\n").max(128),
  confirmPassword: z.string()
}).refine((data) => data.newPassword === data.confirmPassword, {
  message: "两次输入的新密码不一致。",
  path: ["confirmPassword"]
});

export async function changePasswordAction(_state: FormState, formData: FormData): Promise<FormState> {
  const user = await requireUser();
  if (user.accountType === "guest") {
    return { error: "游客账号为共享只读账号，密码只能由管理员设置。" };
  }
  const parsed = passwordSchema.safeParse({
    currentPassword: formData.get("currentPassword"),
    newPassword: formData.get("newPassword"),
    confirmPassword: formData.get("confirmPassword")
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message.trim() || "密码格式不正确。" };
  if (parsed.data.currentPassword === parsed.data.newPassword) {
    return { error: "新密码不能与当前密码相同。" };
  }

  const record = getDb().prepare("SELECT password_hash AS passwordHash FROM users WHERE id = ?")
    .get(user.id) as { passwordHash: string };
  if (!(await verifyPassword(record.passwordHash, parsed.data.currentPassword))) {
    return { error: "当前密码不正确。" };
  }

  const passwordHash = await hashPassword(parsed.data.newPassword);
  getDb().prepare(`
    UPDATE users SET password_hash = ?, must_change_password = 0,
      updated_at = CURRENT_TIMESTAMP WHERE id = ?
  `).run(passwordHash, user.id);
  writeAuditLog(user.id, "修改本人密码", user.id);
  revokeUserSessions(user.id);

  await destroyCurrentSession();
  redirect(withReturnPath("/login?changed=1", formData.get("next")));
}

export async function updateAvatarAction(_state: FormState, formData: FormData): Promise<FormState> {
  const user = await requireUser();
  if (user.accountType === "guest") return { error: "共享游客账号不能修改头像。" };
  if (user.mustChangePassword) return { error: "请先修改初始密码。" };
  const file = formData.get("avatar");
  if (!(file instanceof File) || file.size === 0) return { error: "请选择头像图片。" };
  if (file.size > 2 * 1024 * 1024) return { error: "头像不能超过 2MB。" };
  if (!new Set(["image/jpeg", "image/png", "image/webp"]).has(file.type)) {
    return { error: "仅支持 JPG、PNG 或 WebP 图片。" };
  }

  try {
    const filename = `${user.id}-${randomBytes(8).toString("hex")}.webp`;
    const uploadDir = uploadDirectory();
    await fs.mkdir(uploadDir, { recursive: true });
    const previous = getDb().prepare("SELECT avatar_url AS avatarUrl FROM users WHERE id = ?")
      .get(user.id) as { avatarUrl: string | null };
    const buffer = Buffer.from(await file.arrayBuffer());
    await sharp(buffer, { limitInputPixels: 40_000_000, failOn: "error" })
      .rotate()
      .resize(256, 256, { fit: "cover", position: "centre" })
      .webp({ quality: 82 })
      .toFile(path.join(uploadDir, filename));

    const avatarUrl = `/api/avatars/${filename}`;
    const saved = getDb().prepare(`
      UPDATE users SET avatar_url = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND account_type = 'member' AND deleted_at IS NULL AND is_active = 1
    `).run(avatarUrl, user.id);
    if (!saved.changes) {
      await fs.unlink(path.join(uploadDir, filename));
      return { error: "账号状态已变化，请重新登录。" };
    }
    const previousFilename = previous.avatarUrl?.match(/^\/api\/avatars\/(\d+-[a-f0-9]{16}\.webp)$/)?.[1];
    if (previousFilename && previousFilename !== filename) {
      await fs.unlink(path.join(uploadDir, previousFilename)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") console.error("Failed to remove previous avatar", error);
      });
    }
    writeAuditLog(user.id, "更新头像", user.id);
    revalidatePath("/profile");
    revalidatePath("/scores");
    return { success: "头像已更新。" };
  } catch (error) {
    console.error("Avatar processing failed", error);
    return { error: "图片处理失败，请换一张图片重试。" };
  }
}
