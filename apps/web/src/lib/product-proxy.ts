import { ApiError } from "./api-client.ts";
import {
  guardLocalWrite,
  writeReply as json,
  readWriteBody,
} from "./local-write.ts";
import { createProductClient, ProductApiError } from "./product-client.ts";
import {
  type ProductCreate,
  type ProductPatch,
  productId,
  validEtag,
  validWrite,
} from "./product-input.ts";
/** Only browser requests from this loopback origin; this is not authentication. */
export async function productWrite(
  request: Request,
  id: string | undefined,
  base: string | undefined,
  fetcher: typeof fetch = fetch,
) {
  const guard = guardLocalWrite(request, id ? "PATCH" : "POST");
  if (guard) return guard;
  if (id && !productId.test(id))
    return json({ code: "INVALID_REQUEST", uncertain: false }, 400);
  const key = request.headers.get("idempotency-key");
  const etag = request.headers.get("if-match");
  if (!key || !productId.test(key) || (id && !validEtag(etag)))
    return json({ code: "INVALID_REQUEST", uncertain: false }, 400);
  const parsed = await readWriteBody(request, 8192);
  if (!parsed.ok) return parsed.response;
  const body = parsed.value;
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
