import { productId } from "./product-input.ts";
import { validSaleDate } from "./sale-input.ts";
export type SaleSearch = {
  start_date: string;
  end_date: string;
  product_id: string;
  status: "all" | "confirmed" | "cancelled";
  cursor?: string;
};
export function saleSearch(
  params: Record<string, string | string[] | undefined>,
  today: string,
): { ok: true; query: SaleSearch } | { ok: false; message: string } {
  const allowed = new Set([
    "start_date",
    "end_date",
    "product_id",
    "status",
    "cursor",
  ]);
  if (
    Object.entries(params).some(([k, v]) => !allowed.has(k) || Array.isArray(v))
  )
    return { ok: false, message: "検索条件の指定を確認してください。" };
  const start =
    params.start_date === undefined
      ? `${today.slice(0, 8)}01`
      : params.start_date;
  const end = params.end_date === undefined ? today : params.end_date;
  if (
    !validSaleDate(start) ||
    !validSaleDate(end) ||
    start > end ||
    end === "9999-12-31"
  )
    return {
      ok: false,
      message: "実在する開始日・終了日を正しい順序で入力してください。",
    };
  const days =
    (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) /
      86400000 +
    1;
  if (days > 366)
    return { ok: false, message: "検索期間は366日以内にしてください。" };
  const product = params.product_id ?? "";
  const status = params.status ?? "all";
  const cursor = params.cursor;
  if (
    typeof product !== "string" ||
    (product !== "" && !productId.test(product)) ||
    !["all", "confirmed", "cancelled"].includes(String(status)) ||
    (cursor !== undefined &&
      (typeof cursor !== "string" || cursor.length < 1 || cursor.length > 4096))
  )
    return {
      ok: false,
      message: "商品・状態・ページの指定を確認してください。",
    };
  return {
    ok: true,
    query: {
      start_date: start,
      end_date: end,
      product_id: product.toLowerCase(),
      status: status as SaleSearch["status"],
      ...(cursor !== undefined ? { cursor: cursor as string } : {}),
    },
  };
}
export function saleSearchParams(query: SaleSearch, includeCursor = true) {
  const p = new URLSearchParams({
    start_date: query.start_date,
    end_date: query.end_date,
    status: query.status,
  });
  if (query.product_id) p.set("product_id", query.product_id);
  if (includeCursor && query.cursor) p.set("cursor", query.cursor);
  return p;
}
