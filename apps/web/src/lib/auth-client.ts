import { ApiError, apiOrigin } from "./api-client.ts";
import { object, productId } from "./product-input.ts";
export type LoginResult = {
  access_token: string;
  token_type: "Bearer";
  expires_at: number;
  actor_id: string;
  store_id: string;
};
export class AuthError extends ApiError {}
export function validLogin(
  value: unknown,
): value is { username: string; password: string } {
  return (
    object(value) &&
    Object.keys(value).length === 2 &&
    typeof value.username === "string" &&
    /^[A-Za-z0-9_.@+-]{1,128}$/.test(value.username) &&
    typeof value.password === "string" &&
    value.password.length >= 1 &&
    value.password.length <= 256
  );
}
export function validLoginResult(value: unknown): value is LoginResult {
  return (
    object(value) &&
    Object.keys(value).length === 5 &&
    typeof value.access_token === "string" &&
    /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(
      value.access_token,
    ) &&
    value.access_token.length <= 16384 &&
    value.token_type === "Bearer" &&
    Number.isSafeInteger(value.expires_at) &&
    (value.expires_at as number) > Date.now() / 1000 &&
    (value.expires_at as number) <= Date.now() / 1000 + 3601 &&
    typeof value.actor_id === "string" &&
    productId.test(value.actor_id) &&
    typeof value.store_id === "string" &&
    /^[a-z0-9-]{1,32}$/.test(value.store_id)
  );
}
export async function loginApi(
  base: string | undefined,
  input: { username: string; password: string },
  fetcher: typeof fetch = fetch,
) {
  const origin = apiOrigin(base);
  const signal = AbortSignal.timeout(10000);
  let response: Response;
  try {
    response = await fetcher(new URL("/auth/login", origin), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(input),
      cache: "no-store",
      redirect: "error",
      signal,
    });
  } catch {
    throw new AuthError(signal.aborted ? "timeout" : "network");
  }
  const raw = response.headers.get("x-request-id");
  const id = raw && productId.test(raw) ? raw : undefined;
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new AuthError("http", response.status, id);
  }
  try {
    if (
      response.headers
        .get("content-type")
        ?.split(";")[0]
        .trim()
        .toLowerCase() !== "application/json"
    )
      throw new Error();
    const value: unknown = await response.json();
    if (response.status !== 200 || !validLoginResult(value)) throw new Error();
    return value;
  } catch {
    throw new AuthError("response", response.status, id);
  }
}
