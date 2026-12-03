import { ApiError, apiOrigin } from "./api-client.ts";
import { object, productId } from "./product-input.ts";
import { registeredSale, type SaleCreate } from "./sale-input.ts";

export class SaleApiError extends ApiError {
  readonly code: string;
  constructor(
    kind: ApiError["kind"],
    status?: number,
    requestId?: string,
    code = "UNAVAILABLE",
  ) {
    super(kind, status, requestId);
    this.code = code;
  }
}
const codes = new Set([
  "PRODUCT_NOT_FOUND",
  "PRODUCT_INACTIVE",
  "PRODUCT_CHANGED",
  "IDEMPOTENCY_CONFLICT",
  "VALIDATION_ERROR",
  "FUTURE_SALE_DATE",
  "AMOUNT_LIMIT_EXCEEDED",
]);
export function createSaleClient(
  base: string | undefined,
  fetcher: typeof fetch = fetch,
  timeoutMs = 5000,
) {
  const origin = apiOrigin(base, timeoutMs);
  return {
    async create(body: SaleCreate, key: string) {
      const signal = AbortSignal.timeout(timeoutMs);
      let response: Response;
      try {
        response = await fetcher(new URL("/sales", origin), {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            "Idempotency-Key": key,
          },
          body: JSON.stringify(body),
          cache: "no-store",
          redirect: "error",
          signal,
        });
      } catch {
        throw new SaleApiError(signal.aborted ? "timeout" : "network");
      }
      const rawId = response.headers.get("x-request-id");
      const requestId = rawId && productId.test(rawId) ? rawId : undefined;
      let value: unknown;
      try {
        if (
          response.headers
            .get("content-type")
            ?.split(";")[0]
            .trim()
            .toLowerCase() !== "application/json"
        ) {
          await response.body?.cancel();
          throw new Error();
        }
        value = await response.json();
      } catch {
        throw new SaleApiError(
          signal.aborted ? "timeout" : "response",
          response.status,
          requestId,
        );
      }
      if (!response.ok) {
        const code =
          object(value) &&
          object(value.error) &&
          typeof value.error.code === "string" &&
          codes.has(value.error.code)
            ? value.error.code
            : "UNAVAILABLE";
        throw new SaleApiError("http", response.status, requestId, code);
      }
      const replayed = response.headers.get("idempotency-replayed");
      if (
        response.status !== 201 ||
        response.headers.get("etag") !== '"v1"' ||
        !["true", "false"].includes(replayed ?? "") ||
        !registeredSale(value, body)
      )
        throw new SaleApiError("response", response.status, requestId);
      return { sale: value, replayed: replayed === "true" };
    },
  };
}
