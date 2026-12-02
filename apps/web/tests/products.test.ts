import assert from "node:assert/strict";
import test from "node:test";
import {
  createProductClient,
  ProductApiError,
} from "../src/lib/product-client.ts";
import {
  parseProductForm,
  productQuery,
  validWrite,
} from "../src/lib/product-input.ts";
import { productWrite } from "../src/lib/product-proxy.ts";

const id = "00000000-0000-4000-8000-000000000001";
const key = "00000000-0000-4000-8000-000000000099";
const body = { code: "COFFEE", name: "コーヒー", default_unit_price_yen: 550 };
const product = {
  ...body,
  id,
  is_active: true,
  version: 1,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};
function json(
  value: unknown,
  status = 200,
  headers: Record<string, string> = {},
) {
  return Response.json(value, {
    status,
    headers: { etag: '"v1"', ...headers },
  });
}
const mock = (
  fn: (url: URL, init?: RequestInit) => Response | Promise<Response>,
) =>
  (async (url: string | URL | Request, init?: RequestInit) =>
    fn(new URL(String(url)), init)) as typeof fetch;
for (const price of ["0", "550", "9999999"])
  test(`integer yen accepted: ${price}`, () =>
    assert.equal(parseProductForm("A", "商品", price, false).ok, true));
for (const price of [
  "",
  " ",
  "1.1",
  "1e3",
  "+1",
  "-1",
  "01",
  "1,000",
  "１００",
  "10000000",
  "Infinity",
])
  test(`ambiguous price rejected: ${price}`, () => {
    const value = parseProductForm("A", "商品", price, false);
    assert(!value.ok && value.errors.price);
  });
for (const code of ["a", "_A", "A\n", "A B", "A".repeat(33)])
  test(`invalid code rejected: ${JSON.stringify(code)}`, () =>
    assert.equal(parseProductForm(code, "商品", "0", false).ok, false));
test("Unicode names count code points; whitespace is not silently removed", () => {
  assert.equal(parseProductForm("A", "😀".repeat(100), "0", false).ok, true);
  assert.equal(parseProductForm("A", "😀".repeat(101), "0", false).ok, false);
  assert.equal(parseProductForm("A", " \t\n", "0", false).ok, false);
  const value = parseProductForm("A", " 商品 ", "0", false);
  assert(value.ok);
  assert.equal(value.data.name, " 商品 ");
});
for (const value of [
  { ...body, is_active: true },
  { ...body, version: 2 },
  { ...body, default_unit_price_yen: "1" },
  { ...body, name: null },
  {},
  [],
  null,
])
  test(`create rejects invalid JSON: ${JSON.stringify(value)}`, () =>
    assert.equal(validWrite(value, false), false));
for (const value of [
  {},
  { code: "A" },
  { name: null },
  { is_active: "false" },
  { default_unit_price_yen: true },
  { default_unit_price_yen: -1 },
])
  test(`patch rejects invalid JSON: ${JSON.stringify(value)}`, () =>
    assert.equal(validWrite(value, true), false));
test("partial state update accepts false", () =>
  assert.equal(validWrite({ is_active: false }, true), true));
for (const params of [
  { active: "bad" },
  { cursor: "" },
  { active: ["true", "false"] },
  { limit: "50" },
  { cursor: "x".repeat(4097) },
])
  test(`invalid list conditions: ${JSON.stringify(params).slice(0, 70)}`, () =>
    assert.equal(productQuery(params).ok, false));
test("list defaults to all without a cursor", () =>
  assert.deepEqual(productQuery({}), { ok: true, active: "all" }));

test("list uses fixed local URL, explicit filter and escaped cursor", async () => {
  const api = createProductClient(
    "http://127.0.0.1:8000",
    mock((url, init) => {
      assert.equal(url.pathname, "/products");
      assert.equal(url.searchParams.get("limit"), "10");
      assert.equal(url.searchParams.get("is_active"), "false");
      assert.equal(url.searchParams.get("cursor"), "a+b&c");
      assert.equal(init?.cache, "no-store");
      assert.equal(init?.redirect, "error");
      return json({
        items: [{ ...product, is_active: false }],
        next_cursor: null,
      });
    }),
  );
  assert.equal((await api.list("false", "a+b&c")).items.length, 1);
});
for (const value of [
  { items: [product], next_cursor: "" },
  { items: Array(11).fill(product), next_cursor: null },
  { items: [{ ...product, version: 0 }], next_cursor: null },
  { items: [{ ...product, default_unit_price_yen: 1.5 }], next_cursor: null },
])
  test("invalid product page is not displayed", async () => {
    await assert.rejects(
      createProductClient(
        "http://localhost:8000",
        mock(() => json(value)),
      ).list("all"),
      ProductApiError,
    );
  });
test("filtered list rejects wrong state", async () => {
  await assert.rejects(
    createProductClient(
      "http://localhost:8000",
      mock(() => json({ items: [product], next_cursor: null })),
    ).list("false"),
    ProductApiError,
  );
});
for (const etag of ["v1", 'W/"v1"', '"v2"', '"v0"', '"v2147483648"'])
  test(`ETag must match product version: ${etag}`, async () => {
    await assert.rejects(
      createProductClient(
        "http://localhost:8000",
        mock(() => json(product, 200, { etag })),
      ).get(id),
      ProductApiError,
    );
  });
test("write forwards the caller's key and exact version without retrying", async () => {
  let calls = 0;
  const api = createProductClient(
    "http://localhost:8000",
    mock((_url, init) => {
      calls++;
      const headers = new Headers(init?.headers);
      assert.equal(init?.method, "PATCH");
      assert.equal(headers.get("Idempotency-Key"), key);
      assert.equal(headers.get("If-Match"), '"v1"');
      assert.deepEqual(JSON.parse(String(init?.body)), { is_active: false });
      return json(product);
    }),
  );
  await api.patch(id, { is_active: false }, key, '"v1"');
  assert.equal(calls, 1);
});
test("network/timeout fails safely", async () => {
  const api = createProductClient(
    "http://localhost:8000",
    mock(async (_url, init) => {
      await new Promise((_, reject) =>
        init?.signal?.addEventListener("abort", () =>
          reject(new Error("PRIVATE")),
        ),
      );
      return json(product);
    }),
    5,
  );
  // Keep the event loop alive because AbortSignal.timeout uses an unref'ed timer.
  const alive = setTimeout(() => {}, 100);
  try {
    await assert.rejects(
      api.get(id),
      (e: unknown) =>
        e instanceof ProductApiError &&
        e.kind === "timeout" &&
        !e.message.includes("PRIVATE"),
    );
  } finally {
    clearTimeout(alive);
  }
});
function req(
  options: {
    origin?: string | null;
    headers?: Record<string, string>;
    method?: string;
    body?: string;
    url?: string;
  } = {},
) {
  return new Request(options.url ?? "http://127.0.0.1:3000/api/products", {
    method: options.method ?? "POST",
    headers: {
      "Content-Type": "application/json",
      Host: "127.0.0.1:3000",
      "Idempotency-Key": key,
      ...(options.origin === null
        ? {}
        : { Origin: options.origin ?? "http://127.0.0.1:3000" }),
      ...options.headers,
    },
    body: options.body ?? JSON.stringify(body),
  });
}
for (const origin of [
  null,
  "null",
  "https://evil.example",
  "http://127.0.0.1:3001",
  "http://localhost:3000",
])
  test(`cross-origin or absent Origin never reaches Python: ${origin}`, async () => {
    const response = await productWrite(
      req({ origin }),
      undefined,
      "http://127.0.0.1:8000",
      mock(() => {
        throw Error("must not fetch");
      }),
    );
    assert.equal(response.status, 403);
  });
for (const headers of [
  { "Sec-Fetch-Site": "cross-site" },
  { "Sec-Fetch-Site": "same-site" },
])
  test("fetch-site validation", async () =>
    assert.equal(
      (await productWrite(req({ headers }), undefined, undefined)).status,
      403,
    ));
for (const options of [
  { body: "bad" },
  { headers: { "Idempotency-Key": "bad" } },
  { body: JSON.stringify({ ...body, code: "lowercase" }) },
  { body: JSON.stringify({ ...body, store_id: "other" }) },
  { body: JSON.stringify({ ...body, default_unit_price_yen: 1.2 }) },
])
  test(`malformed write is rejected before Python: ${JSON.stringify(options)}`, async () => {
    const response = await productWrite(
      req(options),
      undefined,
      "http://localhost:8000",
      mock(() => {
        throw Error("must not fetch");
      }),
    );
    assert([400, 422].includes(response.status));
  });
test("actual body size is bounded without Content-Length", async () => {
  const response = await productWrite(
    req({ body: JSON.stringify({ ...body, name: "a".repeat(9000) }) }),
    undefined,
    undefined,
  );
  assert.equal(response.status, 413);
});
test("unsupported content type is rejected", async () =>
  assert.equal(
    (
      await productWrite(
        req({ headers: { "Content-Type": "text/plain" } }),
        undefined,
        undefined,
      )
    ).status,
    415,
  ));
test("successful create does not echo API response", async () => {
  const response = await productWrite(
    req(),
    undefined,
    "http://localhost:8000",
    mock(() => json(product, 201)),
  );
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(response.headers.get("cache-control"), "no-store");
});
test("public Host/Origin can match while Next worker uses a different port", async () => {
  const response = await productWrite(
    req({ url: "http://127.0.0.1:49199/api/products" }),
    undefined,
    "http://localhost:8000",
    mock(() => json(product, 201)),
  );
  assert.equal(response.status, 200);
});
for (const host of [
  "",
  "other.example:3000",
  "user@127.0.0.1:3000",
  "127.0.0.1:3000/path",
  "127.0.0.1:3000,other.example",
])
  test(`untrusted Host rejected: ${host}`, async () => {
    assert.equal(
      (
        await productWrite(
          req({ headers: { Host: host } }),
          undefined,
          undefined,
        )
      ).status,
      403,
    );
  });
test("version conflict returns safe code and request ID, not upstream messages", async () => {
  const response = await productWrite(
    req({
      method: "PATCH",
      body: '{"name":"変更"}',
      headers: { "If-Match": '"v1"' },
    }),
    id,
    "http://localhost:8000",
    mock(() =>
      json({ error: { code: "VERSION_CONFLICT", message: "PRIVATE" } }, 412, {
        "x-request-id": key,
      }),
    ),
  );
  assert.equal(response.status, 412);
  assert.deepEqual(await response.json(), {
    code: "VERSION_CONFLICT",
    requestId: key,
    uncertain: false,
  });
});
for (const scenario of ["network", "malformed", "503"])
  test(`uncertain outcome retains same request: ${scenario}`, async () => {
    const response = await productWrite(
      req(),
      undefined,
      "http://localhost:8000",
      mock(() => {
        if (scenario === "network") throw Error("PRIVATE");
        return scenario === "malformed"
          ? json({ private: "PRIVATE" }, 201)
          : json({ error: { code: "PRIVATE", message: "PRIVATE" } }, 503);
      }),
    );
    assert.equal(response.status, 503);
    const value = await response.json();
    assert.equal(value.uncertain, true);
    assert(!JSON.stringify(value).includes("PRIVATE"));
  });
