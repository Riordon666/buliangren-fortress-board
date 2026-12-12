"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { authenticate } from "@/lib/auth";
import { dashboardPath, withReturnPath } from "@/lib/return-path";

export type LoginState = { error?: string; destination?: string };

const loginSchema = z.object({
  username: z.string().trim().min(1, "请输入账号。").max(40),
  password: z.string().min(1, "请输入密码。").max(128)
});

export async function loginAction(_state: LoginState, formData: FormData): Promise<LoginState> {
  const parsed = loginSchema.safeParse({
    username: formData.get("username"),
    password: formData.get("password")
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message || "请检查登录信息。" };
  }

  const headerStore = await headers();
  const clientKey = headerStore.get("cf-connecting-ip")
    || headerStore.get("x-forwarded-for")?.split(",")[0]?.trim()
    || "unknown";
  const result = await authenticate(parsed.data.username, parsed.data.password, clientKey);
  if (!result.ok) return { error: result.reason };
  return {
    destination: result.user.accountType !== "guest" && result.user.mustChangePassword
      ? withReturnPath("/profile?required=1", formData.get("next"))
      : dashboardPath(formData.get("next"))
  };
}
