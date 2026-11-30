import { ApiError } from "./api-client.ts";
import { createProductClient, ProductApiError } from "./product-client.ts";
import {
  type ProductCreate,
  type ProductPatch,
  productId,
  validEtag,
  validWrite,
} from "./product-input.ts";

const json = (body: unknown, status: number) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
/** Only browser requests from this loopback origin; this is not authentication. */
export async function productWrite(
  request: Request,
  id: string | undefined,
  base: string | undefined,
  fetcher: typeof fetch = fetch,
) {
  const url = new URL(request.url);
  // Next.js may dispatch to a worker at an internal port. The public Host,
  // not request.url's worker port, must agree with the browser's Origin.
  const host = request.headers.get("host");
  let publicUrl: URL;
  try {
    publicUrl = new URL(`http://${host}`);
  } catch {
    return json({ code: "FORBIDDEN", uncertain: false }, 403);
  }
  if (
    url.protocol !== "http:" ||
    !host ||
    publicUrl.host !== host ||
    publicUrl.pathname !== "/" ||
    publicUrl.username ||
    publicUrl.password ||
    publicUrl.search ||
    publicUrl.hash ||
    !["127.0.0.1", "localhost", "[::1]"].includes(publicUrl.hostname) ||
    request.headers.get("origin") !== publicUrl.origin ||
    (request.headers.has("sec-fetch-site") &&
      request.headers.get("sec-fetch-site") !== "same-origin")
  )
    return json({ code: "FORBIDDEN", uncertain: false }, 403);
  if (
    request.method !== (id ? "PATCH" : "POST") ||
    url.search ||
    (id && !productId.test(id))
  )
    return json({ code: "INVALID_REQUEST", uncertain: false }, 400);
  const key = request.headers.get("idempotency-key");
  const etag = request.headers.get("if-match");
  if (!key || !productId.test(key) || (id && !validEtag(etag)))
    return json({ code: "INVALID_REQUEST", uncertain: false }, 400);
  if (
    request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
    "application/json"
  )
    return json({ code: "INVALID_REQUEST", uncertain: false }, 415);
  let body: unknown;
  try {
    // Bound the actual stream, even when Content-Length is missing or incorrect.
    const reader = request.body?.getReader();
    if (!reader) throw new Error();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 8192) {
        await reader.cancel();
        return json({ code: "INVALID_REQUEST", uncertain: false }, 413);
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return json({ code: "INVALID_REQUEST", uncertain: false }, 400);
  }
  if (!validWrite(body, Boolean(id)))
    return json({ code: "VALIDATION_ERROR", uncertain: false }, 422);
  try {
    const api = createProductClient(base, fetcher);
    if (id) await api.patch(id, body as ProductPatch, key, etag as string);
    else await api.create(body as ProductCreate, key);
    // A replay can contain an old version; the UI reads the latest list after success.
    return json({ ok: true }, 200);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    const knownRejection =
      error.kind === "http" &&
      error.status !== undefined &&
      [400, 404, 409, 412, 422, 428].includes(error.status);
    return json(
      {
        code: error instanceof ProductApiError ? error.code : "UNAVAILABLE",
        requestId: error.requestId,
        uncertain: !knownRejection,
      },
      knownRejection ? (error.status as number) : 503,
    );
  }
}
