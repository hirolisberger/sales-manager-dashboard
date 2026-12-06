import { ApiError } from "./api-client.ts";
import { guardLocalWrite, readWriteBody, writeReply } from "./local-write.ts";
import { object, productId, validEtag } from "./product-input.ts";
import { validCorrection } from "./sale-change.ts";
import { SaleApiError } from "./sale-client.ts";
import { japanDate } from "./sale-input.ts";
import { createSaleManagementClient } from "./sale-management-client.ts";
import { validReason } from "./sale-record.ts";
export async function saleChangeWrite(
  request: Request,
  id: string,
  base: string | undefined,
  cancel = false,
  fetcher: typeof fetch = fetch,
  now = new Date(),
) {
  const guard = guardLocalWrite(request, cancel ? "POST" : "PATCH");
  if (guard) return guard;
  const key = request.headers.get("idempotency-key"),
    etag = request.headers.get("if-match");
  if (!productId.test(id) || !key || !productId.test(key) || !validEtag(etag))
    return writeReply({ code: "INVALID_REQUEST", uncertain: false }, 400);
  const parsed = await readWriteBody(request, 24576);
  if (!parsed.ok) return parsed.response;
  const value = parsed.value;
  if (
    cancel
      ? !(
          object(value) &&
          Object.keys(value).length === 1 &&
          validReason(value.reason)
        )
      : !validCorrection(value, japanDate(now))
  )
    return writeReply({ code: "VALIDATION_ERROR", uncertain: false }, 422);
  try {
    const result = await createSaleManagementClient(base, fetcher).change(
      id,
      value as Parameters<
        ReturnType<typeof createSaleManagementClient>["change"]
      >[1],
      key,
      etag,
      cancel,
    );
    return writeReply({ ok: true, ...result }, 200);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    const rejected =
      error.kind === "http" &&
      [400, 404, 409, 412, 422, 428].includes(error.status ?? 0);
    return writeReply(
      {
        code: error instanceof SaleApiError ? error.code : "UNAVAILABLE",
        requestId: error.requestId,
        uncertain: !rejected,
      },
      rejected ? (error.status as number) : 503,
    );
  }
}
