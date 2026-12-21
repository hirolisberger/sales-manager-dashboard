import { NextResponse } from "next/server";
import { AuthError, loginApi, validLogin } from "@/lib/auth-client";
import { guardLocalWrite, readWriteBody, writeReply } from "@/lib/local-write";
import { apiFetch, sessions } from "@/lib/runtime";
import { sessionCookie } from "@/lib/session-store";
export async function POST(request: Request) {
  const guard = guardLocalWrite(request, "POST");
  if (guard) return guard;
  const body = await readWriteBody(request, 4096);
  if (!body.ok) return body.response;
  if (!validLogin(body.value))
    return writeReply({ code: "INVALID_LOGIN" }, 400);
  try {
    const value = await loginApi(
      process.env.API_BASE_URL,
      body.value,
      apiFetch,
    );
    const session = {
      accessToken: value.access_token,
      actorId: value.actor_id,
      storeId: value.store_id,
      expiresAt: value.expires_at * 1000,
    };
    const id = await sessions().create(session);
    const previous = request.headers
      .get("cookie")
      ?.split(";")
      .map((v) => v.trim())
      .find((v) => v.startsWith(`${sessionCookie}=`));
    await sessions().remove(previous?.slice(sessionCookie.length + 1));
    const response = NextResponse.json(
      { ok: true },
      { headers: { "Cache-Control": "no-store" } },
    );
    response.cookies.set(sessionCookie, id, {
      httpOnly: true,
      sameSite: "strict",
      secure: process.env.APP_ENV === "aws",
      path: "/",
      maxAge: Math.max(
        1,
        Math.min(900, Math.floor((session.expiresAt - Date.now()) / 1000)),
      ),
    });
    return response;
  } catch (error) {
    if (!(error instanceof AuthError))
      return writeReply({ code: "AUTH_UNAVAILABLE" }, 503);
    const status =
      error.kind === "http" && [401, 403, 409, 429].includes(error.status ?? 0)
        ? (error.status as number)
        : 503;
    return writeReply(
      {
        code:
          status === 401
            ? "INVALID_LOGIN"
            : status === 403
              ? "FORBIDDEN"
              : status === 429
                ? "TOO_MANY_ATTEMPTS"
                : "AUTH_UNAVAILABLE",
        requestId: error.requestId,
      },
      status,
    );
  }
}
