import { ApiError, apiOrigin } from "./api-client.ts";
import { object, productId, validEtag } from "./product-input.ts";
import { changeMatches, type SaleCorrection } from "./sale-change.ts";
import { SaleApiError } from "./sale-client.ts";
import {
  isRevisionPage,
  isSalePage,
  isStoredSale,
  snapshotMatches,
} from "./sale-record.ts";
import { type SaleSearch, saleSearchParams } from "./sale-search.ts";

const codes = new Set([
  "INVALID_CURSOR",
  "PERIOD_TOO_LONG",
  "QUERY_BUDGET_EXCEEDED",
  "SALE_NOT_FOUND",
  "SALE_CANCELLED",
  "VERSION_CONFLICT",
  "VERSION_LIMIT_EXCEEDED",
  "IDEMPOTENCY_CONFLICT",
  "PRODUCT_NOT_FOUND",
  "PRODUCT_INACTIVE",
  "PRODUCT_CHANGED",
  "VALIDATION_ERROR",
  "FUTURE_SALE_DATE",
  "AMOUNT_LIMIT_EXCEEDED",
]);
export function createSaleManagementClient(
  base: string | undefined,
  fetcher: typeof fetch = fetch,
  timeoutMs = 5000,
) {
  const origin = apiOrigin(base, timeoutMs);
  async function request(
    path: string,
    method = "GET",
    body?: unknown,
    extra: Record<string, string> = {},
  ) {
    const signal = AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await fetcher(new URL(path, origin), {
        method,
        headers: {
          Accept: "application/json",
          ...(body ? { "Content-Type": "application/json" } : {}),
          ...extra,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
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
    if (response.status !== 200)
      throw new SaleApiError("response", response.status, requestId);
    return { value, response, requestId };
  }
  return {
    async list(query: SaleSearch) {
      const p = saleSearchParams(query);
      p.set("limit", "10");
      const r = await request(`/sales?${p}`);
      if (
        !isSalePage(r.value) ||
        r.value.items.some(
          (item) =>
            item.sale_date < query.start_date ||
            item.sale_date > query.end_date ||
            (query.status !== "all" && item.status !== query.status) ||
            (!query.product_id &&
              item.matched_amount_yen !== item.total_amount_yen),
        )
      )
        throw new SaleApiError("response", 200, r.requestId);
      return r.value;
    },
    async get(id: string) {
      if (!productId.test(id)) throw new ApiError("configuration");
      const r = await request(`/sales/${id}`);
      if (
        !isStoredSale(r.value) ||
        r.value.id !== id.toLowerCase() ||
        !snapshotMatches(r.value, r.response.headers.get("etag"))
      )
        throw new SaleApiError("response", 200, r.requestId);
      return { sale: r.value, etag: r.response.headers.get("etag") as string };
    },
    async revisions(id: string, cursor?: string) {
      if (!productId.test(id)) throw new ApiError("configuration");
      const p = new URLSearchParams({ limit: "10" });
      if (cursor) p.set("cursor", cursor);
      const r = await request(`/sales/${id}/revisions?${p}`);
      if (!isRevisionPage(r.value, id.toLowerCase()))
        throw new SaleApiError("response", 200, r.requestId);
      return r.value;
    },
    async change(
      id: string,
      body: SaleCorrection | { reason: string },
      key: string,
      etag: string,
      cancel = false,
    ) {
      if (!productId.test(id) || !productId.test(key) || !validEtag(etag))
        throw new ApiError("configuration");
      const r = await request(
        `/sales/${id}${cancel ? "/cancel" : ""}`,
        cancel ? "POST" : "PATCH",
        body,
        { "Idempotency-Key": key, "If-Match": etag },
      );
      const replayed = r.response.headers.get("idempotency-replayed");
      if (
        !isStoredSale(r.value) ||
        !snapshotMatches(r.value, r.response.headers.get("etag")) ||
        !changeMatches(
          r.value,
          id.toLowerCase(),
          Number(etag.slice(2, -1)),
          body,
          cancel,
        ) ||
        !["true", "false"].includes(replayed ?? "")
      )
        throw new SaleApiError("response", 200, r.requestId);
      return { sale: r.value, replayed: replayed === "true" };
    },
  };
}
