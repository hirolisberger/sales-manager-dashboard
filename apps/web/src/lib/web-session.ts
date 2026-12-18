import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { apiOrigin } from "./api-client";
import { writeReply } from "./local-write";
import { apiFetch, sessions } from "./runtime";
import { sessionCookie, type WebSession } from "./session-store";
export async function readWebSession() {
  const jar = await cookies();
  const id = jar.get(sessionCookie)?.value;
  if (!id) return undefined;
  return sessions().get(id);
}
export async function requireWebSession() {
  const session = await readWebSession();
  if (!session) redirect("/login");
  return session;
}
function tokenFetch(
  session: WebSession,
  onUnauthorized: () => never,
): typeof fetch {
  const base = apiOrigin(process.env.API_BASE_URL);
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== base.origin || url.username || url.password)
      throw new Error("Invalid API destination");
    const headers = new Headers(init?.headers);
    headers.set("Authorization", `Bearer ${session.accessToken}`);
    const response = await apiFetch(input, {
      ...init,
      headers,
      cache: "no-store",
      redirect: "error",
    });
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => {});
      onUnauthorized();
    }
    return response;
  };
}
export async function authenticatedFetch() {
  const session = await requireWebSession();
  return tokenFetch(session, () => redirect("/login?expired=1"));
}
class SessionRejected extends Error {
  constructor(readonly status: number) {
    super("Session rejected");
  }
}
export async function withWebSession(
  request: Request,
  action: (fetcher: typeof fetch) => Promise<Response>,
) {
  const values =
    request.headers
      .get("cookie")
      ?.split(";")
      .map((s) => s.trim())
      .filter((s) => s.startsWith(`${sessionCookie}=`)) ?? [];
  const id =
    values.length === 1 ? values[0].slice(sessionCookie.length + 1) : undefined;
  const session = await sessions().get(id);
  if (!session)
    return writeReply({ code: "UNAUTHENTICATED", uncertain: false }, 401);
  try {
    return await action(
      tokenFetch(session, () => {
        throw new SessionRejected(401);
      }),
    );
  } catch (error) {
    if (!(error instanceof SessionRejected)) throw error;
    await sessions().remove(id);
    return new Response(
      JSON.stringify({ code: "UNAUTHENTICATED", uncertain: false }),
      {
        status: 401,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
          "Set-Cookie": `${sessionCookie}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict${process.env.APP_ENV === "aws" ? "; Secure" : ""}`,
        },
      },
    );
  }
}
