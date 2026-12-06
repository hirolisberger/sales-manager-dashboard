import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createExportClient,
  ExportApiError,
} from "../src/lib/export-client.ts";
import {
  csvBytes,
  type ExportJob,
  exportQuery,
  validCriteria,
  validExportJob,
} from "../src/lib/export-input.ts";
import { exportDownload, exportWrite } from "../src/lib/export-proxy.ts";

const id = "00000000-0000-4000-8000-000000000001",
  requestId = "00000000-0000-4000-8000-000000000099";
const criteria = { start_date: "2025-12-31", end_date: "2026-01-03" };
const data = new TextEncoder().encode(
  '\ufeff"sale_id","line_amount_yen"\r\n"example","1430"\r\n',
);
const digest = Array.from(
  new Uint8Array(await crypto.subtle.digest("SHA-256", data)),
  (b) => b.toString(16).padStart(2, "0"),
).join("");
const job: ExportJob = {
  job_id: id,
  status: "completed",
  criteria,
  created_at: "2026-12-06T00:00:00Z",
  completed_at: "2026-12-06T00:00:01Z",
  expires_at: "2026-12-07T00:00:01Z",
  download_url: `/exports/${id}/download`,
  filename: `sales-${id}.csv`,
  row_count: 4,
  byte_size: data.length,
  sha256: digest,
  amount_yen: 1430,
  sale_count: 3,
  quantity: 4,
};
const response = () =>
  new Response(data, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Length": String(data.length),
      "X-Export-SHA256": digest,
    },
  });
const fake =
  (
    handler?: (url: URL, init?: RequestInit) => Response | Promise<Response>,
  ): typeof fetch =>
  async (url, init) => {
    const path = new URL(String(url));
    assert.equal(path.origin, "http://127.0.0.1:8000");
    assert.equal(init?.cache, "no-store");
    assert.equal(init?.redirect, "error");
    assert(init?.signal instanceof AbortSignal);
    if (handler) return handler(path, init);
    if (path.pathname.endsWith("/download")) return response();
    return Response.json(job, {
      status: init?.method === "POST" ? 201 : 200,
      headers: { "Idempotency-Replayed": "false" },
    });
  };
const req = (headers: Record<string, string> = {}, body: unknown = criteria) =>
  new Request("http://127.0.0.1:3000/api/exports", {
    method: "POST",
    headers: {
      Host: "127.0.0.1:3000",
      Origin: "http://127.0.0.1:3000",
      "Content-Type": "application/json",
      "Idempotency-Key": id,
      ...headers,
    },
    body: JSON.stringify(body),
  });
const get = (
  headers: Record<string, string> = {},
  url = `http://127.0.0.1:3000/api/exports/${id}/download`,
) => new Request(url, { headers: { Host: "127.0.0.1:3000", ...headers } });
test("default export period, canonical filter, no report grouping", () => {
  assert.deepEqual(exportQuery({}, "2026-12-06"), {
    ok: true,
    criteria: { start_date: "2026-12-01", end_date: "2026-12-06" },
  });
  assert.equal(
    exportQuery({ ...criteria, group_by: "day" }, "2026-12-06").ok,
    false,
  );
  assert.equal(
    exportQuery({ ...criteria, start_date: ["a", "b"] }, "2026-12-06").ok,
    false,
  );
  assert(validCriteria(criteria));
  assert(validExportJob(job, criteria));
});
for (const value of [
  null,
  [],
  {},
  { ...criteria, product_id: "" },
  { ...criteria, product_id: null },
  { ...criteria, bucket: "private" },
  { ...criteria, status: "all" },
  { ...criteria, end_date: "2025-11-01" },
  { start_date: "2024-01-01", end_date: "2025-01-01" },
])
  test(`invalid CSV criteria ${JSON.stringify(value)}`, () =>
    assert.equal(validCriteria(value), false));
for (const change of [
  { download_url: "https://example.invalid/private" },
  { download_url: "/exports/other/download" },
  { filename: "../../private" },
  { status: "queued" },
  { job_id: "bad" },
  { sha256: "bad" },
  { byte_size: 2097153 },
  { byte_size: 0 },
  { row_count: 10001 },
  { row_count: 2 },
  { quantity: 2 },
  { amount_yen: -1 },
  { sale_count: 1.5 },
  { created_at: "2026-02-30T00:00:00Z" },
  { completed_at: "2026-12-06T00:00:01+09:00" },
  { expires_at: "2026-12-08T00:00:01Z" },
  { criteria: { ...criteria, key: "PRIVATE" } },
  { unexpected: 1 },
])
  test(`untrusted receipt rejected ${JSON.stringify(change)}`, () =>
    assert.equal(validExportJob({ ...job, ...change }), false));
test("empty and zero amount receipts, criteria mismatch", () => {
  assert(
    validExportJob({
      ...job,
      amount_yen: 0,
      sale_count: 0,
      quantity: 0,
      row_count: 0,
    }),
  );
  assert(validExportJob({ ...job, amount_yen: 0 }));
  assert(!validExportJob(job, { ...criteria, product_id: id }));
});
test("transport forwards only criteria and idempotency key, response checked", async () => {
  const f = fake((_url, init) => {
    assert.equal(init?.method, "POST");
    assert.deepEqual(init?.headers, {
      Accept: "application/json",
      "Content-Type": "application/json",
      "Idempotency-Key": id,
    });
    assert.deepEqual(JSON.parse(init?.body as string), criteria);
    return Response.json(job, {
      status: 201,
      headers: { "idempotency-replayed": "true" },
    });
  });
  assert.deepEqual(
    await createExportClient("http://127.0.0.1:8000", f).create(criteria, id),
    { job, replayed: true },
  );
});
test("download never follows URL in body; validates bytes and digest", async () => {
  const calls: string[] = [];
  const f = fake((url) => {
    calls.push(url.pathname);
    return url.pathname.endsWith("/download") ? response() : Response.json(job);
  });
  const result = await createExportClient("http://127.0.0.1:8000", f).download(
    id,
  );
  assert.deepEqual(result.bytes, data);
  assert.deepEqual(calls, [`/exports/${id}`, `/exports/${id}/download`]);
});
for (const change of [
  { status: 202 },
  { headers: {} },
  { body: { ...job, download_url: "http://evil.invalid" } },
  { body: { ...job, criteria: { ...criteria, end_date: "2026-01-02" } } },
])
  test(`reject creation status headers or mismatched body ${JSON.stringify(change)}`, async () => {
    const f = fake(() =>
      Response.json("body" in change ? change.body : job, {
        status: "status" in change ? change.status : 201,
        headers:
          "headers" in change
            ? change.headers
            : { "Idempotency-Replayed": "false" },
      }),
    );
    await assert.rejects(
      createExportClient("http://127.0.0.1:8000", f).create(criteria, id),
      (e) => e instanceof ExportApiError && e.kind === "response",
    );
  });
for (const code of [
  "EXPORT_LIMIT_EXCEEDED",
  "REPORT_CHANGED",
  "IDEMPOTENCY_CONFLICT",
  "EXPORT_EXPIRED",
  "PRIVATE",
])
  test(`safe HTTP failure ${code}`, async () => {
    const f = fake(() =>
      Response.json(
        { error: { code, message: "PRIVATE" } },
        { status: 503, headers: { "x-request-id": requestId } },
      ),
    );
    await assert.rejects(
      createExportClient("http://127.0.0.1:8000", f).create(criteria, id),
      (e) =>
        e instanceof ExportApiError &&
        e.requestId === requestId &&
        e.code === (code === "PRIVATE" ? "UNAVAILABLE" : code) &&
        !e.message.includes("PRIVATE"),
    );
  });
for (const variant of [
  "corrupt",
  "short",
  "long",
  "content_type",
  "hash_header",
  "stream_failure",
  "oversize",
])
  test(`CSV integrity fails ${variant}`, async () => {
    let r: Response;
    if (variant === "stream_failure")
      r = new Response(
        new ReadableStream({
          start(c) {
            c.error(Error("PRIVATE"));
          },
        }),
        { headers: response().headers },
      );
    else if (variant === "oversize")
      r = new Response(new Uint8Array(2097153), {
        headers: response().headers,
      });
    else {
      r = response();
      if (variant === "corrupt")
        r = new Response(new Uint8Array(data.length), { headers: r.headers });
      if (variant === "short")
        r = new Response(data.slice(1), { headers: r.headers });
      if (variant === "long")
        r = new Response(new Uint8Array(data.length + 1), {
          headers: r.headers,
        });
      if (variant === "content_type")
        r.headers.set("content-type", "text/html");
      if (variant === "hash_header")
        r.headers.set("x-export-sha256", "0".repeat(64));
    }
    await assert.rejects(csvBytes(r, job.byte_size, job.sha256));
  });
test("missing Content-Length after HTTP decompression still checks actual size", async () => {
  const r = response();
  r.headers.delete("content-length");
  assert.deepEqual(await csvBytes(r, data.length, digest), data);
});
test("BFF creation success and no secret headers forwarded", async () => {
  const r = await exportWrite(
    req({ Cookie: "PRIVATE", Authorization: "Bearer PRIVATE" }),
    "http://127.0.0.1:8000",
    fake((_url, init) => {
      assert(!("Cookie" in (init?.headers ?? {})));
      assert(!("Authorization" in (init?.headers ?? {})));
      return Response.json(job, {
        status: 201,
        headers: { "idempotency-replayed": "false" },
      });
    }),
  );
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.deepEqual(await r.json(), { ok: true, job, replayed: false });
});
for (const headers of [
  { Origin: "https://other.example" },
  { Host: "example.com" },
  { "Sec-Fetch-Site": "cross-site" },
  { "Content-Type": "text/plain" },
  { "Idempotency-Key": "bad" },
  { "If-Match": '"v1"' },
] as Record<string, string>[])
  test(`write guard blocks before fetch ${JSON.stringify(headers)}`, async () => {
    const r = await exportWrite(
      req(headers),
      "http://127.0.0.1:8000",
      async () => assert.fail("No API call"),
    );
    assert([400, 403, 415].includes(r.status));
  });
test("write invalid input blocks before fetch", async () => {
  const r = await exportWrite(
    req({}, { ...criteria, bucket: "PRIVATE" }),
    "http://127.0.0.1:8000",
    async () => assert.fail("No API call"),
  );
  assert.equal(r.status, 422);
});
for (const [status, code] of [
  [409, "IDEMPOTENCY_CONFLICT"],
  [410, "EXPORT_EXPIRED"],
  [422, "EXPORT_LIMIT_EXCEEDED"],
  [503, "REPORT_CHANGED"],
] as const)
  test(`proxy safe failure ${status}`, async () => {
    const r = await exportWrite(
      req(),
      "http://127.0.0.1:8000",
      fake(() =>
        Response.json(
          { error: { code, message: "PRIVATE" } },
          { status, headers: { "x-request-id": requestId } },
        ),
      ),
    );
    const body = await r.json();
    assert.equal(r.status, status);
    assert.equal(body.uncertain, status === 503);
    assert.equal(body.code, code);
    assert(!JSON.stringify(body).includes("PRIVATE"));
  });
for (const headers of [
  { Host: "evil.invalid" },
  { Origin: "https://evil.invalid" },
  { "Sec-Fetch-Site": "cross-site" },
] as Record<string, string>[])
  test(`download guard rejects cross-origin ${JSON.stringify(headers)}`, async () => {
    const r = await exportDownload(
      get(headers),
      id,
      "http://127.0.0.1:8000",
      async () => assert.fail("No API call"),
    );
    assert.equal(r.status, 403);
  });
test("download query cannot choose storage key", async () => {
  const r = await exportDownload(
    get({}, `http://127.0.0.1:3000/api/exports/${id}/download?key=PRIVATE`),
    id,
    "http://127.0.0.1:8000",
    async () => assert.fail("No API call"),
  );
  assert.equal(r.status, 400);
});
test("proxy download returns verified attachment", async () => {
  const r = await exportDownload(
    get({ "Sec-Fetch-Site": "same-origin" }),
    id,
    "http://127.0.0.1:8000",
    fake(),
  );
  assert.equal(r.status, 200);
  assert.equal(
    r.headers.get("content-disposition"),
    `attachment; filename="${job.filename}"`,
  );
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(new Uint8Array(await r.arrayBuffer()), data);
});
test("disconnected and timeout create stay safe and uncertain", async () => {
  const r = await exportWrite(req(), "http://127.0.0.1:8000", async () => {
    throw Error("PRIVATE");
  });
  assert.equal(r.status, 503);
  assert.equal((await r.json()).uncertain, true);
  const keep = setTimeout(() => {}, 200);
  try {
    await assert.rejects(
      createExportClient(
        "http://127.0.0.1:8000",
        async (_u, i) =>
          new Promise((_r, reject) =>
            i?.signal?.addEventListener("abort", () =>
              reject(Error("PRIVATE")),
            ),
          ),
        10,
      ).create(criteria, id),
      (e) => e instanceof ExportApiError && e.kind === "timeout",
    );
  } finally {
    clearTimeout(keep);
  }
});
