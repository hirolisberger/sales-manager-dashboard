import { ApiError, apiOrigin } from "./api-client.ts";
import {
  type ActiveFilter,
  object,
  type Product,
  type ProductCreate,
  type ProductPatch,
  type ProductSnapshot,
  productCode,
  productId,
  validEtag,
  validName,
  validPrice,
} from "./product-input.ts";

export class ProductApiError extends ApiError {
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
  "INVALID_CURSOR",
  "PRODUCT_NOT_FOUND",
  "PRODUCT_CODE_CONFLICT",
  "IDEMPOTENCY_CONFLICT",
  "VERSION_CONFLICT",
  "VERSION_LIMIT_EXCEEDED",
  "VALIDATION_ERROR",
]);
function isProduct(value: unknown): value is Product {
  return (
    object(value) &&
    typeof value.id === "string" &&
    productId.test(value.id) &&
    typeof value.code === "string" &&
    productCode.test(value.code) &&
    validName(value.name) &&
    validPrice(value.default_unit_price_yen) &&
    typeof value.is_active === "boolean" &&
    Number.isInteger(value.version) &&
    (value.version as number) >= 1 &&
    (value.version as number) <= 2_147_483_647 &&
    [value.created_at, value.updated_at].every(
      (v) =>
        typeof v === "string" &&
        /^\d{4}-\d{2}-\d{2}T/.test(v) &&
        Number.isFinite(Date.parse(v)),
    )
  );
}
export function createProductClient(
  base: string | undefined,
  fetcher: typeof fetch = fetch,
  timeoutMs = 5_000,
) {
  const origin = apiOrigin(base, timeoutMs);
  async function request(
    path: string,
    method = "GET",
    body?: ProductCreate | ProductPatch,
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
      throw new ProductApiError(signal.aborted ? "timeout" : "network");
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
      throw new ProductApiError(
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
      throw new ProductApiError("http", response.status, requestId, code);
    }
    return { value, response, requestId };
  }
  async function snapshot(
    path: string,
    method = "GET",
    body?: ProductCreate | ProductPatch,
    extra?: Record<string, string>,
  ): Promise<ProductSnapshot> {
    const { value, response, requestId } = await request(
      path,
      method,
      body,
      extra,
    );
    const etag = response.headers.get("etag");
    if (
      response.status !== (method === "POST" ? 201 : 200) ||
      !isProduct(value) ||
      !validEtag(etag) ||
      etag !== `"v${value.version}"`
    )
      throw new ProductApiError("response", response.status, requestId);
    return { product: value, etag };
  }
  async function listPage(
    active: ActiveFilter,
    cursor: string | undefined,
    limit: 10 | 100,
  ): Promise<{ items: Product[]; next_cursor: string | null }> {
    const query = new URLSearchParams({ limit: String(limit) });
    if (active !== "all") query.set("is_active", active);
    if (cursor) query.set("cursor", cursor);
    const { value, response, requestId } = await request(`/products?${query}`);
    if (
      response.status !== 200 ||
      !object(value) ||
      !Array.isArray(value.items) ||
      value.items.length > limit ||
      !value.items.every(isProduct) ||
      (active !== "all" &&
        value.items.some((item) => item.is_active !== (active === "true"))) ||
      !(
        value.next_cursor === null ||
        (typeof value.next_cursor === "string" &&
          value.next_cursor.length > 0 &&
          value.next_cursor.length <= 4096)
      )
    )
      throw new ProductApiError("response", response.status, requestId);
    return {
      items: value.items,
      next_cursor: value.next_cursor as string | null,
    };
  }
  return {
    list: (active: ActiveFilter, cursor?: string) =>
      listPage(active, cursor, 10),
    listActiveOptions: (cursor?: string) => listPage("true", cursor, 100),
    listOptions: (cursor?: string) => listPage("all", cursor, 100),
    get: (id: string) => snapshot(`/products/${encodeURIComponent(id)}`),
    create: (body: ProductCreate, key: string) =>
      snapshot("/products", "POST", body, { "Idempotency-Key": key }),
    patch: (id: string, body: ProductPatch, key: string, etag: string) =>
      snapshot(`/products/${encodeURIComponent(id)}`, "PATCH", body, {
        "Idempotency-Key": key,
        "If-Match": etag,
      }),
  };
}
