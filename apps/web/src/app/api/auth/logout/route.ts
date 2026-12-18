import { NextResponse } from "next/server";
import { guardLocalWrite, readWriteBody, writeReply } from "@/lib/local-write";
import { object } from "@/lib/product-input";
import { sessions } from "@/lib/runtime";
import { sessionCookie } from "@/lib/session-store";
export async function POST(request: Request) {
  const guard = guardLocalWrite(request, "POST");
  if (guard) return guard;
  const parsed = await readWriteBody(request, 16);
  if (!parsed.ok) return parsed.response;
  if (!object(parsed.value) || Object.keys(parsed.value).length)
    return writeReply({ code: "INVALID_REQUEST" }, 400);
  const cookie = request.headers
    .get("cookie")
    ?.split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith(`${sessionCookie}=`));
  await sessions().remove(cookie?.slice(sessionCookie.length + 1));
  const response = NextResponse.json(
    { ok: true },
    { headers: { "Cache-Control": "no-store" } },
  );
  response.cookies.set(sessionCookie, "", {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.APP_ENV === "aws",
    path: "/",
    maxAge: 0,
  });
  return response;
}
