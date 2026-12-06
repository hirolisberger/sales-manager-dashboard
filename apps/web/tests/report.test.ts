import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createReportClient,
  ReportApiError,
} from "../src/lib/report-client.ts";
import {
  barHeight,
  bucketKeys,
  type DashboardQuery,
  dashboardQuery,
  matchingReports,
  reportParams,
  validProductReport,
  validSalesReport,
} from "../src/lib/report-input.ts";

const id = "00000000-0000-4000-8000-000000000001",
  tea = "00000000-0000-4000-8000-000000000002";
const q: DashboardQuery = {
  start_date: "2025-12-31",
  end_date: "2026-01-03",
  group_by: "day",
  product_id: "",
};
const totals = { amount_yen: 1430, sale_count: 3, quantity: 4 };
const time = () => ({
  ...q,
  product_id: undefined,
  ...totals,
  rows: [
    { bucket: "2025-12-31", amount_yen: 880, sale_count: 1, quantity: 2 },
    { bucket: "2026-01-01", amount_yen: 0, sale_count: 0, quantity: 0 },
    { bucket: "2026-01-02", amount_yen: 550, sale_count: 1, quantity: 1 },
    { bucket: "2026-01-03", amount_yen: 0, sale_count: 1, quantity: 1 },
  ],
});
const sales = () => {
  const { product_id: _, ...value } = time();
  return value;
};
const products = () => ({
  start_date: q.start_date,
  end_date: q.end_date,
  ...totals,
  rows: [
    { product_id: id, amount_yen: 1100, sale_count: 3, quantity: 3 },
    { product_id: tea, amount_yen: 330, sale_count: 1, quantity: 1 },
  ],
});
test("default is JST supplied current month through today", () =>
  assert.deepEqual(dashboardQuery({}, "2026-12-06"), {
    ok: true,
    query: {
      start_date: "2026-12-01",
      end_date: "2026-12-06",
      group_by: "day",
      product_id: "",
    },
  }));
for (const params of [
  { group_by: "year" },
  { group_by: "" },
  { group_by: ["day", "month"] },
  { status: "all" },
  { cursor: "x" },
  { limit: "1" },
  { start_date: "2026-02-30" },
  { start_date: "2026-01-04", end_date: q.end_date },
  { start_date: "2025-01-01", end_date: "2026-01-02" },
  { product_id: "bad" },
  { end_date: "9999-12-31" },
  { start_date: "" },
  { end_date: ["2026-01-01"] },
])
  test(`reject invalid dashboard query ${JSON.stringify(params)}`, () =>
    assert.equal(dashboardQuery({ ...q, ...params }, "2026-12-06").ok, false));
test("accept leap year 366 days, month and canonicalize product", () => {
  const r = dashboardQuery(
    {
      start_date: "2024-01-01",
      end_date: "2024-12-31",
      group_by: "month",
      product_id: id.toUpperCase(),
    },
    "2026-12-06",
  );
  assert(r.ok);
  assert.equal(bucketKeys(r.query).length, 12);
  assert.equal(r.query.product_id, id);
});
test("query serialization omits blank product, status and product group_by", () => {
  assert.deepEqual(
    [...reportParams(q).keys()],
    ["start_date", "end_date", "group_by"],
  );
  assert.deepEqual(
    [...reportParams({ ...q, product_id: id }, false).keys()],
    ["start_date", "end_date", "product_id"],
  );
});
for (const [query, keys] of [
  [q, ["2025-12-31", "2026-01-01", "2026-01-02", "2026-01-03"]],
  [{ ...q, group_by: "month" }, ["2025-12", "2026-01"]],
  [
    { ...q, start_date: "2024-02-28", end_date: "2024-03-01" },
    ["2024-02-28", "2024-02-29", "2024-03-01"],
  ],
  [{ ...q, start_date: "0001-01-01", end_date: "0001-01-01" }, ["0001-01-01"]],
] as [DashboardQuery, string[]][])
  test(`buckets inclusive and clipped ${JSON.stringify(query)}`, () =>
    assert.deepEqual(bucketKeys(query), keys));
test("valid daily report includes zero fill and zero priced sale", () =>
  assert(validSalesReport(sales(), q)));
test("valid month report sums all three quantities", () =>
  assert(
    validSalesReport(
      {
        ...sales(),
        group_by: "month",
        rows: [
          { bucket: "2025-12", amount_yen: 880, sale_count: 1, quantity: 2 },
          { bucket: "2026-01", amount_yen: 550, sale_count: 2, quantity: 2 },
        ],
      },
      { ...q, group_by: "month" },
    ),
  ));
test("product sale counts are overlapping, not additive", () => {
  assert(validProductReport(products(), q));
  assert.equal(
    products().rows.reduce((n, r) => n + r.sale_count, 0),
    4,
  );
  assert(matchingReports(sales(), products()));
});
for (const field of ["amount_yen", "sale_count", "quantity"] as const)
  for (const value of [-1, 1.5, "3", true, null, Number.MAX_SAFE_INTEGER + 1])
    test(`reject unsafe ${field} ${JSON.stringify(value)}`, () => {
      const s = sales();
      assert(!validSalesReport({ ...s, [field]: value }, q));
      assert(!validProductReport({ ...products(), [field]: value }, q));
    });
for (const mutate of [
  (s: ReturnType<typeof sales>) => {
    s.rows.pop();
  },
  (s: ReturnType<typeof sales>) => {
    s.rows.reverse();
  },
  (s: ReturnType<typeof sales>) => {
    s.rows[1].bucket = s.rows[0].bucket;
  },
  (s: ReturnType<typeof sales>) => {
    s.rows[0].amount_yen++;
  },
  (s: ReturnType<typeof sales>) => {
    s.rows[0].sale_count++;
  },
  (s: ReturnType<typeof sales>) => {
    s.rows[0].quantity++;
  },
])
  test("reject missing, duplicate, unordered or inconsistent time rows", () => {
    const s = sales();
    mutate(s);
    assert(!validSalesReport(s, q));
  });
for (const extra of [
  { unexpected: 1 },
  { start_date: "2025-12-30" },
  { group_by: "month" },
  { rows: null },
  { rows: [] },
  { amount_yen: 0, sale_count: 0, quantity: 4 },
])
  test(`reject malformed report head ${JSON.stringify(extra)}`, () =>
    assert(!validSalesReport({ ...sales(), ...extra }, q)));
for (const extra of [
  { product_id: "bad" },
  { product_id: `${id.toUpperCase()}A` },
  { sale_count: 0 },
  { sale_count: 4, quantity: 4 },
  { amount_yen: 1101 },
  { quantity: 4 },
  { unexpected: 1 },
])
  test(`reject malformed product rows ${JSON.stringify(extra)}`, () => {
    const p = products();
    p.rows[0] = { ...p.rows[0], ...extra };
    assert.equal(validProductReport(p, q), false);
  });
test("product duplicate and reverse ordering rejected", () => {
  const p = products();
  p.rows.reverse();
  assert.equal(validProductReport(p, q), false);
  p.rows = [p.rows[0], p.rows[0]];
  assert.equal(validProductReport(p, q), false);
});
test("empty is a successful zero report, not an error", () => {
  const z = { amount_yen: 0, sale_count: 0, quantity: 0 };
  assert(
    validSalesReport(
      {
        ...sales(),
        ...z,
        rows: bucketKeys(q).map((bucket) => ({ bucket, ...z })),
      },
      q,
    ),
  );
  assert(validProductReport({ ...products(), ...z, rows: [] }, q));
});
test("product filter is exact and preserves sale count", () => {
  const p = {
    ...products(),
    amount_yen: 330,
    sale_count: 1,
    quantity: 1,
    rows: [products().rows[1]],
  };
  assert.equal(validProductReport(p, { ...q, product_id: tea }), true);
  assert.equal(validProductReport(p, { ...q, product_id: id }), false);
  assert(
    !validProductReport(
      { ...p, sale_count: 2, quantity: 2 },
      { ...q, product_id: tea },
    ),
  );
});
test("safe integer maximum remains exact and BigInt sums reject overflow", () => {
  const max = Number.MAX_SAFE_INTEGER;
  const one = { ...q, end_date: q.start_date };
  assert(
    validSalesReport(
      {
        ...sales(),
        end_date: q.start_date,
        amount_yen: max,
        sale_count: 1,
        quantity: 1,
        rows: [
          { bucket: q.start_date, amount_yen: max, sale_count: 1, quantity: 1 },
        ],
      },
      one,
    ),
  );
  const p = products();
  p.amount_yen = max;
  p.rows[0].amount_yen = max;
  p.rows[1].amount_yen = 1;
  assert.equal(validProductReport(p, q), false);
  assert.equal(barHeight(max, max), 200);
  assert.equal(barHeight(1, max), 1);
  assert.equal(barHeight(0, 0), 0);
  assert.equal(barHeight(0, 1), 0);
  assert.equal(barHeight(550, 1100), 100);
});
const base = "http://127.0.0.1:8000";
const fake =
  (transform?: (v: unknown, path: string) => Response): typeof fetch =>
  async (url, init) => {
    assert.equal(init?.method, "GET");
    assert.equal(init?.cache, "no-store");
    assert.equal(init?.redirect, "error");
    assert.deepEqual(init?.headers, { Accept: "application/json" });
    assert(init?.signal instanceof AbortSignal);
    const path = new URL(String(url));
    assert.equal(
      path.searchParams.has("group_by"),
      path.pathname === "/reports/sales",
    );
    assert.equal(path.searchParams.has("status"), false);
    const v = path.pathname === "/reports/sales" ? sales() : products();
    return transform ? transform(v, path.pathname) : Response.json(v);
  };
test("parallel minimal no-store GET requests validate both reports", async () => {
  const r = await createReportClient(base, fake()).load(q);
  assert.deepEqual(r, { time: sales(), products: products() });
});
for (const code of [
  "REPORT_CHANGED",
  "REPORT_BUDGET_EXCEEDED",
  "QUERY_BUDGET_EXCEEDED",
  "REPORT_LIMIT_EXCEEDED",
  "PERIOD_TOO_LONG",
  "PRIVATE",
])
  test(`safe error code ${code}`, async () => {
    await assert.rejects(
      createReportClient(
        base,
        fake(() =>
          Response.json(
            { error: { code, message: "PRIVATE" } },
            { status: 503, headers: { "x-request-id": id } },
          ),
        ),
      ).load(q),
      (e: unknown) =>
        e instanceof ReportApiError &&
        e.code === (code === "PRIVATE" ? "UNAVAILABLE" : code) &&
        e.requestId === id &&
        !e.message.includes("PRIVATE"),
    );
  });
test("individually valid different totals fail closed", async () => {
  const f = fake((v, path) => {
    if (path === "/reports/products") {
      const p = products();
      p.amount_yen += 550;
      p.quantity++;
      p.rows[0].amount_yen += 550;
      p.rows[0].quantity++;
      return Response.json(p);
    }
    return Response.json(v);
  });
  await assert.rejects(
    createReportClient(base, f).load(q),
    (e: unknown) =>
      e instanceof ReportApiError && e.code === "INCONSISTENT_REPORT",
  );
});
for (const response of [
  () => Response.json({}),
  () =>
    new Response("PRIVATE", {
      headers: { "content-type": "text/html", "x-request-id": "PRIVATE" },
    }),
  () => new Response("{", { headers: { "content-type": "application/json" } }),
  () => Response.json(sales(), { status: 201 }),
])
  test("bad shape, content type, JSON and status are safe errors", async () => {
    await assert.rejects(
      createReportClient(base, fake(response)).load(q),
      (e: unknown) =>
        e instanceof ReportApiError &&
        e.kind === "response" &&
        !e.message.includes("PRIVATE") &&
        e.requestId === undefined,
    );
  });
test("network fails safely", async () => {
  await assert.rejects(
    createReportClient(base, async () => {
      throw Error("PRIVATE");
    }).load(q),
    (e: unknown) => e instanceof ReportApiError && e.kind === "network",
  );
});
test("timeout aborts owned request", async () => {
  const keep = setTimeout(() => {}, 200);
  try {
    await assert.rejects(
      createReportClient(
        base,
        async (_u, i) =>
          new Promise((_resolve, reject) =>
            i?.signal?.addEventListener("abort", () =>
              reject(Error("PRIVATE")),
            ),
          ),
        10,
      ).load(q),
      (e: unknown) => e instanceof ReportApiError && e.kind === "timeout",
    );
  } finally {
    clearTimeout(keep);
  }
});
