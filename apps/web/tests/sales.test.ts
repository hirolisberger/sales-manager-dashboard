import assert from "node:assert/strict";
import test from "node:test";
import { createProductClient } from "../src/lib/product-client.ts";
import type { Product } from "../src/lib/product-input.ts";
import { CatalogError, readSaleCatalog } from "../src/lib/sale-catalog.ts";
import { createSaleClient, SaleApiError } from "../src/lib/sale-client.ts";
import {
  japanDate,
  MAX_SALE_AMOUNT,
  parseSaleForm,
  registeredSale,
  type SaleCreate,
  type SaleDraftLine,
  salePreview,
  validSaleDate,
  validSaleWrite,
} from "../src/lib/sale-input.ts";
import { saleWrite } from "../src/lib/sale-proxy.ts";

const id = "00000000-0000-4000-8000-000000000001";
const key = "00000000-0000-4000-8000-000000000099";
const today = "2026-12-03";
const now = new Date("2026-12-02T15:00:00Z");
const draft: SaleDraftLine = {
  key: 1,
  productId: id,
  price: "550",
  quantity: "2",
};
const body: SaleCreate = {
  sale_date: today,
  lines: [{ product_id: id, unit_price_yen: 550, quantity: 2 }],
};
const sale = {
  id: key,
  sale_date: today,
  currency: "JPY",
  status: "confirmed",
  version: 1,
  total_amount_yen: 1100,
  created_at: "2026-12-03T00:00:00Z",
  updated_at: "2026-12-03T00:00:00Z",
  lines: [
    {
      ...body.lines[0],
      line_id: "00000000-0000-4000-8000-000000000002",
      line_no: 1,
      product_code: "COFFEE",
      product_name: "コーヒー",
      line_amount_yen: 1100,
    },
  ],
};
const mock = (
  f: (url: URL, init?: RequestInit) => Response | Promise<Response>,
) =>
  (async (url: string | URL | Request, init?: RequestInit) =>
    f(new URL(String(url)), init)) as typeof fetch;
const response = (
  value: unknown = sale,
  status = 201,
  extra: Record<string, string> = {},
) =>
  Response.json(value, {
    status,
    headers: { etag: '"v1"', "idempotency-replayed": "false", ...extra },
  });
for (const value of ["2026-12-03", "2024-02-29", "2000-02-29", "0001-01-01"])
  test(`calendar date accepted: ${value}`, () =>
    assert.equal(validSaleDate(value), true));
for (const value of [
  "2026-02-29",
  "2100-02-29",
  "2026-02-30",
  "0000-01-01",
  "2026-00-01",
  "2026-13-01",
  "2026-01-00",
  "2026-1-01",
  "2026-01-01\n",
  "2026-01-01T00:00:00Z",
  null,
  20261203,
])
  test(`calendar date rejected: ${JSON.stringify(value)}`, () =>
    assert.equal(validSaleDate(value), false));
test("JST boundary and year boundary are explicit", () => {
  assert.equal(japanDate(new Date("2026-12-02T14:59:59Z")), "2026-12-02");
  assert.equal(japanDate(new Date("2026-12-02T15:00:00Z")), "2026-12-03");
  assert.equal(japanDate(new Date("2026-12-31T15:00:00Z")), "2027-01-01");
});
test("past date, zero price and repeated products are accepted", () => {
  const value = parseSaleForm(
    "2026-01-01",
    [
      { ...draft, price: "0" },
      { ...draft, key: 2 },
    ],
    today,
    new Set([id]),
  );
  assert(value.ok);
  assert.equal(value.total, 1100n);
  assert.equal(value.body.lines.length, 2);
  assert.deepEqual(Object.keys(value.body), ["sale_date", "lines"]);
});
for (const field of ["price", "quantity"] as const)
  for (const value of ["", " ", "1.5", "1e3", "+1", "-1", "01", "１", "1,000"])
    test(`${field} rejects ambiguous text: ${JSON.stringify(value)}`, () => {
      const result = parseSaleForm(
        today,
        [{ ...draft, [field]: value }],
        today,
        new Set([id]),
      );
      assert(!result.ok && result.errors.fields[1][field]);
      assert.equal(salePreview([{ ...draft, [field]: value }]).total, null);
    });
for (const line of [
  { ...draft, price: "10000000" },
  { ...draft, quantity: "0" },
  { ...draft, quantity: "10000" },
  { ...draft, productId: "bad" },
])
  test(`invalid line ${JSON.stringify(line)}`, () =>
    assert.equal(parseSaleForm(today, [line], today, new Set([id])).ok, false));
test("missing/inactive product and future date are rejected", () => {
  assert.equal(parseSaleForm(today, [draft], today, new Set()).ok, false);
  const future = parseSaleForm("2026-12-04", [draft], today, new Set([id]));
  assert(!future.ok && future.errors.date);
});
for (const count of [0, 51])
  test(`line count rejects ${count}`, () =>
    assert.equal(
      parseSaleForm(
        today,
        Array.from({ length: count }, (_, i) => ({ ...draft, key: i })),
        today,
        new Set([id]),
      ).ok,
      false,
    ));
test("fifty lines are accepted", () =>
  assert.equal(
    parseSaleForm(
      today,
      Array.from({ length: 50 }, (_, i) => ({ ...draft, key: i })),
      today,
      new Set([id]),
    ).ok,
    true,
  ));
test("BigInt calculates exact inclusive amount boundary", () => {
  const lines = [
    { ...draft, price: "9999999", quantity: "1000" },
    { ...draft, key: 2, price: "999", quantity: "1" },
  ];
  assert.equal(salePreview(lines).total, MAX_SALE_AMOUNT);
  assert.equal(parseSaleForm(today, lines, today, new Set([id])).ok, true);
  const over = parseSaleForm(
    today,
    [...lines, { ...draft, key: 3, price: "1", quantity: "1" }],
    today,
    new Set([id]),
  );
  assert(!over.ok && over.errors.amount);
});
for (const value of [
  null,
  [],
  {},
  { ...body, total_amount_yen: 1100 },
  { ...body, sale_date: "2026-12-04" },
  { ...body, lines: [] },
  { ...body, lines: Array(51).fill(body.lines[0]) },
  { ...body, lines: [{ ...body.lines[0], unit_price_yen: "550" }] },
  { ...body, lines: [{ ...body.lines[0], quantity: true }] },
  { ...body, lines: [{ ...body.lines[0], quantity: 1.5 }] },
  { ...body, lines: [{ ...body.lines[0], product_name: "渡さない" }] },
  { ...body, lines: [{ ...body.lines[0], quantity: null }] },
  {
    ...body,
    lines: [{ ...body.lines[0], unit_price_yen: 9999999, quantity: 9999 }],
  },
])
  test(`untrusted write rejected: ${JSON.stringify(value).slice(0, 95)}`, () =>
    assert.equal(validSaleWrite(value, today), false));
test("JSON body accepts safe integers and no client totals", () =>
  assert.equal(validSaleWrite(body, today), true));
test("registration result matches submitted money", () =>
  assert(registeredSale(sale, body)));
for (const patch of [
  { total_amount_yen: 1099 },
  { total_amount_yen: "1100" },
  { total_amount_yen: 1.5 },
  { version: 2 },
  { status: "cancelled" },
  { currency: "USD" },
  { id: "bad" },
  { sale_date: "2026-12-02" },
  { created_at: "bad" },
  { lines: [] },
])
  test(`unexpected registration response: ${JSON.stringify(patch)}`, () =>
    assert.equal(registeredSale({ ...sale, ...patch }, body), false));
for (const patch of [
  { line_no: 2 },
  { line_id: "bad" },
  { product_id: key },
  { product_name: " " },
  { product_code: "lower" },
  { quantity: 3 },
  { unit_price_yen: 549 },
  { line_amount_yen: 1101 },
])
  test(`unexpected registration line: ${JSON.stringify(patch)}`, () =>
    assert.equal(
      registeredSale(
        { ...sale, lines: [{ ...sale.lines[0], ...patch }] },
        body,
      ),
      false,
    ));
test("success transport is fixed POST, no-store, bounded and header-minimal", async () => {
  const api = createSaleClient(
    "http://127.0.0.1:8000",
    mock((url, init) => {
      assert.equal(url.href, "http://127.0.0.1:8000/sales");
      assert.equal(init?.method, "POST");
      assert.equal(init?.cache, "no-store");
      assert.equal(init?.redirect, "error");
      assert.deepEqual(JSON.parse(String(init?.body)), body);
      const h = new Headers(init?.headers);
      assert.equal(h.get("Idempotency-Key"), key);
      assert.equal(h.get("Cookie"), null);
      assert.equal(h.get("Authorization"), null);
      assert.equal(h.get("If-Match"), null);
      return response();
    }),
  );
  assert.deepEqual(await api.create(body, key), { sale, replayed: false });
});
test("saved response replay is accepted", async () =>
  assert.equal(
    (
      await createSaleClient(
        "http://localhost:8000",
        mock(() => response(sale, 201, { "idempotency-replayed": "true" })),
      ).create(body, key)
    ).replayed,
    true,
  ));
for (const extra of [
  { etag: 'W/"v1"' },
  { etag: '"v2"' },
  { "idempotency-replayed": "" },
] as Record<string, string>[])
  test("bad success headers leave outcome uncertain", async () =>
    assert.rejects(
      createSaleClient(
        "http://localhost:8000",
        mock(() => response(sale, 201, extra)),
      ).create(body, key),
      SaleApiError,
    ));
for (const scenario of [
  "network",
  "html",
  "bad-json",
  "wrong-total",
  "wrong-status",
])
  test(`transport failure ${scenario}`, async () => {
    const api = createSaleClient(
      "http://localhost:8000",
      mock(() => {
        if (scenario === "network") throw new Error("PRIVATE");
        if (scenario === "html") return new Response("PRIVATE");
        if (scenario === "bad-json")
          return new Response("PRIVATE", {
            headers: { "content-type": "application/json" },
          });
        return response(
          scenario === "wrong-total" ? { ...sale, total_amount_yen: 1 } : sale,
          scenario === "wrong-status" ? 200 : 201,
        );
      }),
    );
    await assert.rejects(
      api.create(body, key),
      (e: unknown) =>
        e instanceof SaleApiError && !e.message.includes("PRIVATE"),
    );
  });
function request(
  options: {
    origin?: string | null;
    headers?: Record<string, string>;
    body?: string;
    url?: string;
  } = {},
) {
  return new Request(options.url ?? "http://127.0.0.1:3000/api/sales", {
    method: "POST",
    headers: {
      Host: "127.0.0.1:3000",
      "Content-Type": "application/json",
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
])
  test(`sale proxy rejects origin ${origin}`, async () =>
    assert.equal(
      (
        await saleWrite(
          request({ origin }),
          undefined,
          mock(() => {
            throw Error("not called");
          }),
          now,
        )
      ).status,
      403,
    ));
for (const headers of [
  { Host: "other.example" },
  { "Sec-Fetch-Site": "cross-site" },
  { "Idempotency-Key": "bad" },
  { "If-Match": '"v1"' },
  { "Content-Type": "text/plain" },
] as Record<string, string>[])
  test(`sale proxy rejects headers ${JSON.stringify(headers)}`, async () =>
    assert(
      [400, 403, 415].includes(
        (
          await saleWrite(
            request({ headers }),
            undefined,
            mock(() => {
              throw Error("not called");
            }),
            now,
          )
        ).status,
      ),
    ));
test("proxy uses public Host despite internal worker port", async () =>
  assert.equal(
    (
      await saleWrite(
        request({ url: "http://127.0.0.1:49200/api/sales" }),
        "http://localhost:8000",
        mock(() => response()),
        now,
      )
    ).status,
    200,
  ));
test("proxy rejects oversized JSON and malformed body before Python", async () => {
  assert.equal(
    (
      await saleWrite(
        request({ body: "a".repeat(17000) }),
        undefined,
        undefined,
        now,
      )
    ).status,
    413,
  );
  assert.equal(
    (await saleWrite(request({ body: "bad" }), undefined, undefined, now))
      .status,
    400,
  );
  assert.equal(
    (
      await saleWrite(
        request({ body: JSON.stringify({ ...body, total_amount_yen: 1100 }) }),
        undefined,
        undefined,
        now,
      )
    ).status,
    422,
  );
});
test("proxy passes a checked registration result", async () =>
  assert.deepEqual(
    await (
      await saleWrite(
        request(),
        "http://localhost:8000",
        mock(() => response()),
        now,
      )
    ).json(),
    { ok: true, sale, replayed: false },
  ));
for (const [status, code] of [
  [404, "PRODUCT_NOT_FOUND"],
  [409, "PRODUCT_INACTIVE"],
  [409, "PRODUCT_CHANGED"],
  [409, "IDEMPOTENCY_CONFLICT"],
  [422, "FUTURE_SALE_DATE"],
  [422, "AMOUNT_LIMIT_EXCEEDED"],
] as const)
  test(`safe API rejection ${code}`, async () => {
    const result = await saleWrite(
      request(),
      "http://localhost:8000",
      mock(() =>
        response(
          { error: { code, message: "PRIVATE", details: ["PRIVATE"] } },
          status,
          { "x-request-id": key },
        ),
      ),
      now,
    );
    assert.equal(result.status, status);
    assert.deepEqual(await result.json(), {
      code,
      requestId: key,
      uncertain: false,
    });
  });
for (const mode of ["disconnect", "503", "malformed"])
  test(`proxy preserves uncertain outcome ${mode}`, async () => {
    const result = await saleWrite(
      request(),
      "http://localhost:8000",
      mock(() => {
        if (mode === "disconnect") throw Error("PRIVATE");
        return mode === "503"
          ? response({ error: { code: "PRIVATE" } }, 503)
          : response({ private: "PRIVATE" });
      }),
      now,
    );
    assert.equal(result.status, 503);
    const value = await result.json();
    assert.equal(value.uncertain, true);
    assert(!JSON.stringify(value).includes("PRIVATE"));
  });
function product(index: number): Product {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    code: `P${index}`,
    name: `商品${index}`,
    default_unit_price_yen: 100,
    is_active: true,
    version: 1,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}
test("catalog reads every page including a terminal empty page at 1000 items", async () => {
  let calls = 0;
  const items = await readSaleCatalog(async () => {
    calls++;
    return calls <= 10
      ? {
          items: Array.from({ length: 100 }, (_, i) =>
            product((calls - 1) * 100 + i),
          ),
          next_cursor: String(calls),
        }
      : { items: [], next_cursor: null };
  });
  assert.equal(items.length, 1000);
  assert.equal(calls, 11);
});
for (const mode of ["too-many", "duplicate", "cursor-cycle", "inactive"])
  test(`catalog fails as a whole: ${mode}`, async () => {
    let calls = 0;
    await assert.rejects(
      readSaleCatalog(async () => {
        calls++;
        if (mode === "too-many")
          return {
            items: Array.from({ length: 100 }, (_, i) =>
              product((calls - 1) * 100 + i),
            ),
            next_cursor: String(calls),
          };
        if (mode === "duplicate")
          return { items: [product(1), product(1)], next_cursor: null };
        if (mode === "inactive")
          return {
            items: [{ ...product(1), is_active: false }],
            next_cursor: null,
          };
        return { items: [], next_cursor: "same" };
      }),
      CatalogError,
    );
  });
test("catalog transport always uses active true and limit 100", async () => {
  const api = createProductClient(
    "http://localhost:8000",
    mock((url) => {
      assert.equal(url.searchParams.get("limit"), "100");
      assert.equal(url.searchParams.get("is_active"), "true");
      return Response.json({
        items: Array.from({ length: 100 }, (_, i) => product(i)),
        next_cursor: null,
      });
    }),
  );
  assert.equal((await api.listActiveOptions()).items.length, 100);
});
