import assert from "node:assert/strict";
import test from "node:test";
import {
  changeMatches,
  correctionForm,
  validCorrection,
} from "../src/lib/sale-change.ts";
import { saleChangeWrite } from "../src/lib/sale-change-proxy.ts";
import { SaleApiError } from "../src/lib/sale-client.ts";
import { createSaleManagementClient } from "../src/lib/sale-management-client.ts";
import {
  isRevisionPage,
  isSalePage,
  isStoredSale,
  type StoredSale,
  validReason,
} from "../src/lib/sale-record.ts";
import { saleSearch, saleSearchParams } from "../src/lib/sale-search.ts";

const id = "00000000-0000-4000-8000-000000000014",
  pid = "00000000-0000-4000-8000-000000000001",
  lid = "00000000-0000-4000-8000-000000000002",
  key = "00000000-0000-4000-8000-000000000003";
const now = new Date("2026-12-06T00:00:00Z");
const today = "2026-12-06";
const original: StoredSale = {
  id,
  sale_date: "2026-01-01",
  currency: "JPY",
  status: "confirmed",
  version: 1,
  total_amount_yen: 1100,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  lines: [
    {
      product_id: pid,
      line_id: lid,
      line_no: 1,
      product_code: "COFFEE",
      product_name: "保存時のコーヒー",
      unit_price_yen: 550,
      quantity: 2,
      line_amount_yen: 1100,
    },
  ],
};
const corrected: StoredSale = {
  ...original,
  version: 2,
  sale_date: "2026-01-02",
  total_amount_yen: 550,
  lines: [{ ...original.lines[0], quantity: 1, line_amount_yen: 550 }],
};
const cancelled: StoredSale = { ...corrected, status: "cancelled", version: 3 };
const patch = {
  sale_date: "2026-01-02",
  lines: [{ product_id: pid, line_id: lid, unit_price_yen: 550, quantity: 1 }],
  reason: "数量の訂正",
};
const summary = ({ lines: _, ...head }: StoredSale) => ({
  ...head,
  matched_amount_yen: head.total_amount_yen,
  matched_quantity: 2,
});
const clone = <T>(v: T): T => structuredClone(v);
const mock = (
  f: (url: string, init: RequestInit) => Promise<Response> | Response,
) =>
  ((url: URL | string | Request, init?: RequestInit) =>
    Promise.resolve(f(String(url), init ?? {}))) as typeof fetch;
const response = (
  value: unknown,
  headers: Record<string, string> = {},
  status = 200,
) =>
  new Response(JSON.stringify(value), {
    status,
    headers: {
      "content-type": "application/json",
      etag: '"v2"',
      "idempotency-replayed": "false",
      ...headers,
    },
  });
const req = (
  body: unknown = patch,
  extra: Record<string, string> = {},
  url = `http://localhost:3000/api/sales/${id}`,
  method = "PATCH",
) =>
  new Request(url, {
    method,
    headers: {
      Host: "localhost:3000",
      Origin: "http://localhost:3000",
      "Content-Type": "application/json",
      "Idempotency-Key": key,
      "If-Match": '"v1"',
      ...extra,
    },
    body: JSON.stringify(body),
  });
test("default search is current JST month with exact ten-row API query", () => {
  const r = saleSearch({}, today);
  assert(r.ok);
  assert.deepEqual(r.query, {
    start_date: "2026-12-01",
    end_date: today,
    product_id: "",
    status: "all",
  });
});
for (const [start, end, ok] of [
  ["2024-01-01", "2024-12-31", true],
  ["2024-01-01", "2025-01-01", false],
  ["0001-01-01", "0001-01-01", true],
  ["2026-01-02", "2026-01-01", false],
  ["2026-02-29", "2026-03-01", false],
  ["2026-12-07", "2026-12-07", true],
  ["9999-12-31", "9999-12-31", false],
] as const)
  test(`search date interval ${start}/${end}`, () =>
    assert.equal(
      saleSearch({ start_date: start, end_date: end }, today).ok,
      ok,
    ));
for (const q of [
  { start_date: "" },
  { end_date: "" },
  { status: "invalid" },
  { product_id: "bad" },
  { cursor: "" },
  { cursor: "x".repeat(4097) },
  { status: ["all", "cancelled"] },
  { limit: "1" },
  { actor_id: "admin" },
])
  test(`reject ambiguous search ${JSON.stringify(q).slice(0, 80)}`, () =>
    assert.equal(saleSearch(q, today).ok, false));
test("next page preserves all filters; search reset drops cursor", () => {
  const r = saleSearch(
    {
      start_date: "2026-01-01",
      end_date: "2026-01-02",
      product_id: pid,
      status: "cancelled",
      cursor: "a+b/c=",
    },
    today,
  );
  assert(r.ok);
  assert.equal(saleSearchParams(r.query).get("cursor"), "a+b/c=");
  assert.equal(saleSearchParams(r.query, false).has("cursor"), false);
  assert.equal(saleSearchParams(r.query, false).get("product_id"), pid);
});
for (const v of [original, corrected, cancelled])
  test(`current snapshots accept ${v.status} version ${v.version}`, () =>
    assert(isStoredSale(v)));
for (const change of [
  { version: 0 },
  { version: 2147483648 },
  { status: "unknown" },
  { total_amount_yen: 0 },
  { lines: [] },
  { lines: [{ ...original.lines[0], quantity: 1 }] },
  { lines: [{ ...original.lines[0], product_name: " " }] },
  { created_at: "not-a-date" },
])
  test(`reject malformed stored sale ${JSON.stringify(change).slice(0, 70)}`, () =>
    assert(!isStoredSale({ ...original, ...change })));
test("summary exposes matched amount separately and validates order and duplicates", () => {
  assert(
    isSalePage({
      items: [{ ...summary(original), matched_amount_yen: 330 }],
      next_cursor: null,
    }),
  );
  assert(
    !isSalePage({
      items: [summary(original), summary(original)],
      next_cursor: null,
    }),
  );
  assert(
    !isSalePage({
      items: [summary(original), summary(corrected)],
      next_cursor: null,
    }),
  );
  assert(
    !isSalePage({
      items: [{ ...summary(original), matched_amount_yen: 1101 }],
      next_cursor: null,
    }),
  );
  assert(
    !isSalePage({
      items: [{ ...summary(original), matched_quantity: 0 }],
      next_cursor: null,
    }),
  );
  assert(isSalePage({ items: [], next_cursor: "next" }));
});
const revisions = [
  {
    sale_id: id,
    version: 1,
    operation: "created",
    actor_id: "local-admin",
    occurred_at: original.created_at,
    reason: null,
    before: null,
    after: original,
  },
  {
    sale_id: id,
    version: 2,
    operation: "corrected",
    actor_id: "local-admin",
    occurred_at: original.created_at,
    reason: "数量の訂正",
    before: original,
    after: corrected,
  },
  {
    sale_id: id,
    version: 3,
    operation: "cancelled",
    actor_id: "local-admin",
    occurred_at: original.created_at,
    reason: "誤登録",
    before: corrected,
    after: cancelled,
  },
];
test("history validates registration correction and cancellation with before/after", () =>
  assert(isRevisionPage({ items: revisions, next_cursor: null }, id)));
for (const [name, edit] of Object.entries({
  wrong_sale: { sale_id: pid },
  bad_reason: { reason: " " },
  missing_before: { before: null },
  bad_version: { version: 4 },
  wrong_state: { after: { ...cancelled, status: "confirmed" } },
}))
  test(`history rejects ${name}`, () => {
    const items = clone(revisions);
    Object.assign(items[2], edit);
    assert(!isRevisionPage({ items, next_cursor: null }, id));
  });
test("history order must increase", () =>
  assert(
    !isRevisionPage(
      { items: [revisions[1], revisions[0]], next_cursor: null },
      id,
    ),
  ));
for (const [value, valid] of [
  ["", false],
  [" \n", false],
  ["😀".repeat(500), true],
  ["あ".repeat(501), false],
  [null, false],
  ["数量誤り", true],
] as const)
  test(`reason unicode length ${String(value).length}`, () =>
    assert.equal(validReason(value), valid));
test("correction keeps line identity and historical inactive product with entered price", () => {
  const r = correctionForm(
    "2026-01-02",
    [{ key: 1, lineId: lid, productId: pid, price: "501", quantity: "3" }],
    today,
    new Set(),
    { sale: original, etag: '"v1"' },
    "訂正",
  );
  assert(r.ok);
  assert.equal(r.body.lines[0].line_id, lid);
  assert.equal(r.body.lines[0].unit_price_yen, 501);
  assert(!("refresh_product_snapshot" in r.body.lines[0]));
});
test("new line cannot borrow inactive product from another existing line", () => {
  const r = correctionForm(
    "2026-01-01",
    [{ key: 2, productId: pid, price: "550", quantity: "1" }],
    today,
    new Set(),
    { sale: original, etag: '"v1"' },
    "訂正",
  );
  assert(!r.ok);
  assert(r.errors.fields[2].product);
});
for (const body of [
  { ...patch, actor_id: "admin" },
  { ...patch, reason: " " },
  { ...patch, lines: [{ ...patch.lines[0], line_id: null }] },
  { ...patch, lines: [...patch.lines, ...patch.lines] },
  { ...patch, lines: [{ ...patch.lines[0], refresh_product_snapshot: true }] },
  { ...patch, lines: [{ ...patch.lines[0], quantity: 1.5 }] },
])
  test("reject malformed correction body", () =>
    assert(!validCorrection(body, today)));
test("valid correction and new lines omit ID rather than null", () => {
  assert(validCorrection(patch, today));
  assert(
    validCorrection(
      {
        ...patch,
        lines: [{ product_id: pid, unit_price_yen: 0, quantity: 1 }],
      },
      today,
    ),
  );
  assert(changeMatches(corrected, id, 1, patch, false));
  assert(!changeMatches(corrected, id, 2, patch, false));
});
test("GET detail fixes path and validates ETag", async () => {
  const api = createSaleManagementClient(
    "http://localhost:8000",
    mock((url, init) => {
      assert.equal(new URL(url).pathname, `/sales/${id}`);
      assert.equal(init.cache, "no-store");
      assert.equal(init.redirect, "error");
      return response(original, { etag: '"v1"' });
    }),
  );
  assert.deepEqual(await api.get(id), { sale: original, etag: '"v1"' });
  await assert.rejects(
    createSaleManagementClient(
      "http://localhost:8000",
      mock(() => response(original, { etag: '"v2"' })),
    ).get(id),
    SaleApiError,
  );
});
test("GET list uses fixed ten rows, full filters and rejects out-of-period data", async () => {
  const q = {
    start_date: "2026-01-01",
    end_date: "2026-01-01",
    product_id: "",
    status: "all" as const,
    cursor: "abc+=",
  };
  const api = createSaleManagementClient(
    "http://localhost:8000",
    mock((url, init) => {
      const u = new URL(url);
      assert.equal(u.searchParams.get("limit"), "10");
      assert.equal(u.searchParams.get("cursor"), "abc+=");
      assert.equal(init.method, "GET");
      return response({ items: [summary(original)], next_cursor: null });
    }),
  );
  assert.equal((await api.list(q)).items.length, 1);
  await assert.rejects(
    createSaleManagementClient(
      "http://localhost:8000",
      mock(() => response({ items: [summary(corrected)], next_cursor: null })),
    ).list(q),
    SaleApiError,
  );
});
test("PATCH forwards only fixed key etag and JSON; replay accepted", async () => {
  const api = createSaleManagementClient(
    "http://localhost:8000",
    mock((url, init) => {
      assert.equal(new URL(url).pathname, `/sales/${id}`);
      assert.equal(init.method, "PATCH");
      const h = new Headers(init.headers);
      assert.equal(h.get("If-Match"), '"v1"');
      assert.equal(h.get("Idempotency-Key"), key);
      assert(!h.has("Authorization"));
      assert(!h.has("Cookie"));
      assert.deepEqual(JSON.parse(String(init.body)), patch);
      return response(corrected, { "idempotency-replayed": "true" });
    }),
  );
  assert((await api.change(id, patch, key, '"v1"')).replayed);
});
test("cancel requires cancelled status and next version", async () => {
  const api = createSaleManagementClient(
    "http://localhost:8000",
    mock((url, init) => {
      assert(new URL(url).pathname.endsWith("/cancel"));
      assert.equal(init.method, "POST");
      return response(cancelled, { etag: '"v3"' });
    }),
  );
  assert.equal(
    (await api.change(id, { reason: "取消" }, key, '"v2"', true)).sale.status,
    "cancelled",
  );
});
for (const type of [
  "bad-version",
  "bad-status",
  "bad-money",
  "bad-id",
  "bad-line-order",
  "bad-replay",
  "html",
  "malformed",
  "disconnect",
])
  test(`mutation outcome unknown on ${type}`, async () => {
    const api = createSaleManagementClient(
      "http://localhost:8000",
      mock(() => {
        if (type === "disconnect") throw Error("PRIVATE_SECRET");
        if (type === "html") return new Response("PRIVATE_SECRET");
        if (type === "malformed")
          return new Response("{", {
            headers: { "content-type": "application/json" },
          });
        return response(
          {
            ...corrected,
            ...(type === "bad-version" ? { version: 3 } : {}),
            ...(type === "bad-status" ? { status: "cancelled" } : {}),
            ...(type === "bad-money" ? { total_amount_yen: 0 } : {}),
            ...(type === "bad-id" ? { id: pid } : {}),
            ...(type === "bad-line-order"
              ? { lines: [{ ...corrected.lines[0], line_id: pid }] }
              : {}),
          },
          type === "bad-replay" ? { "idempotency-replayed": "invalid" } : {},
        );
      }),
    );
    await assert.rejects(api.change(id, patch, key, '"v1"'), SaleApiError);
  });
for (const [status, code] of [
  [412, "VERSION_CONFLICT"],
  [409, "SALE_CANCELLED"],
  [404, "SALE_NOT_FOUND"],
  [422, "VALIDATION_ERROR"],
  [503, "UNAVAILABLE"],
] as const)
  test(`proxy maps ${status} safely`, async () => {
    const r = await saleChangeWrite(
      req(),
      id,
      "http://localhost:8000",
      false,
      mock(() =>
        response(
          { error: { code, message: "PRIVATE_SECRET" } },
          { "x-request-id": key },
          status,
        ),
      ),
      now,
    );
    const value = await r.json();
    assert.equal(value.uncertain, status === 503);
    assert.equal(value.requestId, key);
    assert(!JSON.stringify(value).includes("PRIVATE_SECRET"));
  });
for (const headers of [
  { Origin: "https://other.example" },
  { Host: "evil.example" },
  { "Sec-Fetch-Site": "cross-site" },
  { "If-Match": "*" },
  { "Idempotency-Key": "bad" },
  { "Content-Type": "text/plain" },
])
  test(`proxy rejects header ${JSON.stringify(headers)}`, async () => {
    let called = false;
    const r = await saleChangeWrite(
      req(
        patch,
        Object.fromEntries(
          Object.entries(headers).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        ),
      ),
      id,
      undefined,
      false,
      mock(() => {
        called = true;
        throw Error();
      }),
      now,
    );
    assert([400, 403, 415].includes(r.status));
    assert(!called);
  });
test("proxy validates body size and cancellation reason before API", async () => {
  const no = mock(() => {
    throw Error("not called");
  });
  assert.equal(
    (
      await saleChangeWrite(
        req({ ...patch, reason: "x".repeat(25000) }),
        id,
        undefined,
        false,
        no,
        now,
      )
    ).status,
    413,
  );
  assert.equal(
    (
      await saleChangeWrite(
        req(
          { reason: " ", actor_id: "admin" },
          {},
          `http://localhost:3000/api/sales/${id}/cancel`,
          "POST",
        ),
        id,
        undefined,
        true,
        no,
        now,
      )
    ).status,
    422,
  );
});
test("proxy success yields validated sale and supports uncertain retry", async () => {
  const r = await saleChangeWrite(
    req(),
    id,
    "http://localhost:8000",
    false,
    mock(() => response(corrected)),
    now,
  );
  assert.equal(r.status, 200);
  assert.equal((await r.json()).sale.version, 2);
  const failed = await saleChangeWrite(
    req(),
    id,
    "http://localhost:8000",
    false,
    mock(() => {
      throw Error("PRIVATE_SECRET");
    }),
    now,
  );
  assert.equal(failed.status, 503);
  assert.equal((await failed.json()).uncertain, true);
});
