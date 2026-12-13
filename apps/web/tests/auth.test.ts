import assert from "node:assert/strict";
import test from "node:test";
import {
  loginApi,
  validLogin,
  validLoginResult,
} from "../src/lib/auth-client.ts";
import { SessionStore } from "../src/lib/session-store.ts";

const uuid = "00000000-0000-4000-8000-000000000001";
const reply = () => ({
  access_token: "abc.def.ghi",
  token_type: "Bearer",
  expires_at: Math.floor(Date.now() / 1000) + 900,
  actor_id: uuid,
  store_id: "demo",
});
const json = (v: unknown, status = 200, headers = {}) =>
  new Response(JSON.stringify(v), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
test("opaque session is random, copied, bounded, expires, revocable and no token in ID", () => {
  let now = 1000;
  const store = new SessionStore(() => now, 2);
  const value = {
    accessToken: "private-token",
    actorId: uuid,
    storeId: "demo",
    expiresAt: now + 3600000,
  };
  const first = store.create(value),
    second = store.create(value);
  assert.notEqual(first, second);
  assert(/^[A-Za-z0-9_-]{43}$/.test(first));
  assert(!first.includes("private"));
  assert.equal(store.get(first)?.expiresAt, 901000);
  const read = store.get(first);
  if (read) read.actorId = "changed";
  assert.equal(store.get(first)?.actorId, uuid);
  assert.throws(() => store.create(value));
  store.remove(second);
  assert.equal(store.get(second), undefined);
  assert.equal(store.get(`${first}x`), undefined);
  now = 901000;
  assert.equal(store.get(first), undefined);
  assert.throws(() => store.create({ ...value, expiresAt: now - 1 }));
});
for (const input of [
  null,
  {},
  { username: "a", password: "" },
  { username: " a", password: "x" },
  { username: "a", password: "x", role: "admin" },
  { username: "a", password: "x".repeat(257) },
])
  test(`invalid login ${JSON.stringify(input).slice(0, 65)}`, () =>
    assert(!validLogin(input)));
test("local demo credentials accepted without trimming", () =>
  assert(validLogin({ username: "demo-admin", password: " dummy " })));
for (const patch of [
  { access_token: "not-jwt" },
  { token_type: "other" },
  { expires_at: 0 },
  { expires_at: Math.floor(Date.now() / 1000) + 7200 },
  { actor_id: "outside" },
  { store_id: "../other" },
  { extra: "private" },
])
  test(`invalid token envelope ${JSON.stringify(patch)}`, () =>
    assert(!validLoginResult({ ...reply(), ...patch })));
test("login transport no-store redirects error forwards no cookies and has deadline", async () => {
  let seen: RequestInit | undefined;
  const value = await loginApi(
    "http://127.0.0.1:8000",
    { username: "demo-admin", password: "dummy" },
    async (url, init) => {
      assert.equal(String(url), "http://127.0.0.1:8000/auth/login");
      seen = init;
      return json(reply());
    },
  );
  assert(validLoginResult(value));
  assert.equal(seen?.cache, "no-store");
  assert.equal(seen?.redirect, "error");
  assert(seen?.signal);
  assert(!new Headers(seen?.headers).has("cookie"));
});
for (const status of [401, 403, 409, 429, 503])
  test(`safe login failure ${status}`, async () => {
    await assert.rejects(
      loginApi(
        "http://127.0.0.1:8000",
        { username: "a", password: "dummy" },
        async () =>
          json({ error: { message: "PRIVATE" } }, status, {
            "X-Request-ID": uuid,
          }),
      ),
      (e: unknown) =>
        e instanceof Error &&
        !e.message.includes("PRIVATE") &&
        (e as { status?: number }).status === status,
    );
  });
test("malformed success and network failure do not expose token/credential", async () => {
  for (const fetcher of [
    async () => json({ ...reply(), expires_at: 0 }),
    async () => {
      throw new Error("PRIVATE");
    },
  ])
    await assert.rejects(
      loginApi(
        "http://127.0.0.1:8000",
        { username: "a", password: "dummy" },
        fetcher,
      ),
      (e: unknown) => e instanceof Error && !e.message.includes("PRIVATE"),
    );
});
