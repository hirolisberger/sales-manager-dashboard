import assert from "node:assert/strict";
import test from "node:test";
import { ApiError } from "../src/lib/api-client.ts";
import { createImportClient } from "../src/lib/import-client.ts";
import {
  importFile,
  validImportBody,
  validImportResult,
  validPreview,
} from "../src/lib/import-input.ts";
import { importWrite } from "../src/lib/import-proxy.ts";

const hash = "a".repeat(64),
  id = "00000000-0000-4000-8000-000000000001";
const preview = {
  valid: true,
  source_sha256: hash,
  preview_hash: hash,
  row_count: 1,
  sale_count: 1,
  created_sale_count: 1,
  duplicate_sale_count: 0,
  amount_yen: 550,
  quantity: 1,
  errors: [],
  errors_truncated: false,
  groups: [
    {
      external_sale_id: "A",
      sale_date: "2026-01-01",
      row_count: 1,
      amount_yen: 550,
      is_duplicate: false,
    },
  ],
};
const result = {
  import_id: id,
  source_sha256: hash,
  imported_at: "2026-01-01T00:00:00Z",
  row_count: 1,
  sale_count: 1,
  created_sale_count: 1,
  duplicate_sale_count: 0,
  amount_yen: 550,
  quantity: 1,
  items: [
    { external_sale_id: "A", sale_id: id, status: "created", row_count: 1 },
  ],
};
const json = (v: unknown, status = 200, headers = {}) =>
  new Response(JSON.stringify(v), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
const request = (body: unknown, commit = false, headers = {}) =>
  new Request(`http://127.0.0.1:3000/api/imports${commit ? "" : "/preview"}`, {
    method: "POST",
    headers: {
      Host: "127.0.0.1:3000",
      Origin: "http://127.0.0.1:3000",
      "Content-Type": "application/json",
      ...(commit ? { "Idempotency-Key": id } : {}),
      ...headers,
    },
    body: JSON.stringify(body),
  });
test("UTF8 file retains BOM and rejects legacy bytes, empty and oversized before read", async () => {
  const bytes = new TextEncoder().encode("\ufeffheader\n");
  assert.equal(
    await importFile({
      size: bytes.length,
      arrayBuffer: async () => bytes.buffer,
    }),
    "\ufeffheader\n",
  );
  await assert.rejects(
    importFile({
      size: 1,
      arrayBuffer: async () => Uint8Array.of(0xff).buffer,
    }),
    /UTF-8/,
  );
  for (const size of [0, 65537])
    await assert.rejects(
      importFile({
        size,
        arrayBuffer: async () => {
          throw new Error("must not read");
        },
      }),
      /64KiB/,
    );
});
for (const body of [
  { csv_text: "" },
  { csv_text: "a", actor: "admin" },
  { csv_text: "a", preview_hash: "x" },
  { csv_text: "あ".repeat(22000) },
  null,
  { csv_text: 1 },
])
  test(`strict bounded request ${JSON.stringify(body).slice(0, 60)}`, () =>
    assert.equal(validImportBody(body, false), false));
test("valid preview and result including all-duplicate zero totals", () => {
  assert(validPreview(preview));
  assert(validImportResult(result));
  assert(
    validPreview({
      ...preview,
      created_sale_count: 0,
      duplicate_sale_count: 1,
      amount_yen: 0,
      quantity: 0,
      groups: [{ ...preview.groups[0], is_duplicate: true }],
    }),
  );
  assert(
    validImportResult({
      ...result,
      created_sale_count: 0,
      duplicate_sale_count: 1,
      amount_yen: 0,
      quantity: 0,
      items: [{ ...result.items[0], status: "duplicate" }],
    }),
  );
  assert(
    validPreview({
      ...preview,
      valid: false,
      preview_hash: null,
      row_count: 0,
      sale_count: 0,
      created_sale_count: 0,
      amount_yen: 0,
      quantity: 0,
      groups: [],
      errors: [
        {
          row: 2,
          column: "quantity",
          code: "INVALID_INTEGER",
          message: "整数を入力",
        },
      ],
    }),
  );
});
for (const patch of [
  { preview_hash: "bad" },
  { row_count: 2 },
  { amount_yen: 551 },
  { sale_count: 2 },
  { errors_truncated: true },
  { groups: [{ ...preview.groups[0], external_sale_id: "=SUM(A1)" }] },
  { groups: [{ ...preview.groups[0], row_count: 21 }] },
  { errors: [{ row: 99, column: "file", code: "BAD", message: "x" }] },
])
  test(`untrusted preview rejected ${JSON.stringify(patch)}`, () =>
    assert.equal(validPreview({ ...preview, ...patch }), false));
for (const patch of [
  { sale_count: 2 },
  { amount_yen: -1 },
  { quantity: 1.1 },
  { created_sale_count: 0, duplicate_sale_count: 1 },
  { items: [{ ...result.items[0], sale_id: "https://example.com" }] },
  { source_sha256: "bad" },
  { imported_at: "2026-01-01" },
  { extra: "PRIVATE" },
])
  test(`untrusted receipt rejected ${JSON.stringify(patch)}`, () =>
    assert.equal(validImportResult({ ...result, ...patch }), false));
test("preview and commit transport: no-store, redirect blocked, only JSON and key forwarded", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const client = createImportClient(
    "http://127.0.0.1:8000",
    async (url, init) => {
      calls.push({ url: String(url), init: init as RequestInit });
      return calls.length === 1
        ? json(preview)
        : json(result, 201, { "Idempotency-Replayed": "true" });
    },
  );
  assert.deepEqual((await client({ csv_text: "a" })).value, preview);
  assert((await client({ csv_text: "a", preview_hash: hash }, id)).replayed);
  assert.equal(calls[0].url, "http://127.0.0.1:8000/imports/sales/preview");
  assert.equal(calls[1].url, "http://127.0.0.1:8000/imports/sales");
  for (const c of calls) {
    assert.equal(c.init.cache, "no-store");
    assert.equal(c.init.redirect, "error");
    assert(c.init.signal);
    assert(!("cookie" in (c.init.headers as object)));
  }
  assert(!new Headers(calls[0].init.headers).has("idempotency-key"));
  assert.equal(new Headers(calls[1].init.headers).get("idempotency-key"), id);
});
for (const base of [
  undefined,
  "https://example.com",
  "http://127.0.0.1:8000/path",
  "http://x:secret@localhost:8000",
])
  test(`API destination rejected before fetch ${String(base)}`, () =>
    assert.throws(
      () =>
        createImportClient(base, async () => {
          throw new Error();
        }),
      ApiError,
    ));
test("proxy cross-origin and oversized request never fetch", async () => {
  const never = async () => {
    throw new Error("must not fetch");
  };
  assert.equal(
    (
      await importWrite(
        request({ csv_text: "a" }, false, { Origin: "https://other.example" }),
        "http://127.0.0.1:8000",
        false,
        never,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await importWrite(
        request({ csv_text: "a", preview_hash: hash }, true, {
          "Idempotency-Key": "bad",
        }),
        "http://127.0.0.1:8000",
        true,
        never,
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await importWrite(
        request({ csv_text: "a".repeat(410000) }),
        "http://127.0.0.1:8000",
        false,
        never,
      )
    ).status,
    413,
  );
});
for (const [status, uncertain] of [
  [409, false],
  [422, false],
  [503, true],
] as const)
  test(`proxy safe errors ${status}`, async () => {
    const r = await importWrite(
      request({ csv_text: "a", preview_hash: hash }, true),
      "http://127.0.0.1:8000",
      true,
      async () =>
        json(
          {
            error: {
              code: status === 409 ? "PREVIEW_CHANGED" : "INTERNAL_PRIVATE",
              message: "SECRET",
            },
          },
          status,
          { "X-Request-ID": id },
        ),
    );
    const v = await r.json();
    assert.equal(v.uncertain, uncertain);
    assert.equal(v.requestId, id);
    assert(!JSON.stringify(v).includes("SECRET"));
    assert(!JSON.stringify(v).includes("PRIVATE"));
  });
test("invalid success receipt and dropped reply remain uncertain for commit", async () => {
  for (const fetcher of [
    async () =>
      json({ ...result, items: [] }, 201, { "Idempotency-Replayed": "false" }),
    async () => {
      throw new Error("PRIVATE");
    },
  ]) {
    const r = await importWrite(
      request({ csv_text: "a", preview_hash: hash }, true),
      "http://127.0.0.1:8000",
      true,
      fetcher,
    );
    assert.equal(r.status, 503);
    assert.equal((await r.json()).uncertain, true);
  }
});
