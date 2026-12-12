import { NextRequest, NextResponse } from "next/server";
import { dashboardPath } from "@/lib/return-path";

export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  const { pathname, search } = request.nextUrl;
  headers.set("x-fortress-page", dashboardPath(pathname + search));
  // Authorization and mandatory password checks use the session in lib/auth.
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ["/home/:path*", "/scores/:path*", "/packages/:path*", "/reports/:path*", "/compare/:path*", "/admin/:path*", "/profile/:path*"]
};
