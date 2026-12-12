// Only preserve known dashboard routes and their public navigation state.
const destinations = new Set(["/home", "/profile", "/scores", "/packages", "/compare", "/reports", "/admin"]);

export function dashboardPath(value: unknown): string {
  if (typeof value !== "string" || value.length > 512) return "/home";
  const [path, search] = value.split("?", 2);
  if (!destinations.has(path)) return "/home";
  const params = new URLSearchParams(search);
  const safe = new URLSearchParams();
  const week = params.get("week");
  const tab = params.get("tab");
  const date = params.get("date");
  if (week && /^[1-9]\d{0,14}$/.test(week)) safe.set("week", week);
  if (path === "/packages" && date && /^\d{4}-\d{2}-\d{2}$/.test(date)) safe.set("date", date);
  if (path === "/admin" && tab && ["settle", "scores", "accounts", "logs"].includes(tab)) safe.set("tab", tab);
  return safe.size ? path + "?" + safe.toString() : path;
}

export function withReturnPath(entry: string, target: unknown) {
  const path = dashboardPath(target);
  return path === "/home" ? entry : entry + (entry.includes("?") ? "&" : "?") + "next=" + encodeURIComponent(path);
}
