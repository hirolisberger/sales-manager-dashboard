import { ApiError } from "./api-client.ts";
import { guardLocalWrite, readWriteBody, writeReply } from "./local-write.ts";
import { productId } from "./product-input.ts";
import { createSaleClient, SaleApiError } from "./sale-client.ts";
import { japanDate, validSaleWrite } from "./sale-input.ts";

export async function saleWrite(
  request: Request,
  base: string | undefined,
  fetcher: typeof fetch = fetch,
  now = new Date(),
) {
  const guard = guardLocalWrite(request, "POST");
  if (guard) return guard;
  const key = request.headers.get("idempotency-key");
  if (!key || !productId.test(key) || request.headers.has("if-match"))
    return writeReply({ code: "INVALID_REQUEST", uncertain: false }, 400);
  const parsed = await readWriteBody(request, 16384);
  if (!parsed.ok) return parsed.response;
  if (!validSaleWrite(parsed.value, japanDate(now)))
    return writeReply({ code: "VALIDATION_ERROR", uncertain: false }, 422);
  try {
    const result = await createSaleClient(base, fetcher).create(
      parsed.value,
      key,
    );
    return writeReply({ ok: true, ...result }, 200);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    const rejected =
      error.kind === "http" &&
      error.status !== undefined &&
      [400, 404, 409, 422].includes(error.status);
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
