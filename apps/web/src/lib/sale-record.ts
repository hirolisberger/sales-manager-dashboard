import { object, productId, validEtag } from "./product-input.ts";
import {
  registeredSale,
  type Sale,
  validSaleDate,
  validSaleWrite,
} from "./sale-input.ts";

export type StoredSale = Omit<Sale, "version" | "status"> & {
  version: number;
  status: "confirmed" | "cancelled";
};
export type SaleSnapshot = { sale: StoredSale; etag: string };
export type SaleSummary = Omit<StoredSale, "lines"> & {
  matched_amount_yen: number;
  matched_quantity: number;
};
export type SalePage = { items: SaleSummary[]; next_cursor: string | null };
export type SaleRevision = {
  sale_id: string;
  version: number;
  operation: "created" | "corrected" | "cancelled";
  actor_id: string;
  occurred_at: string;
  reason: string | null;
  before: StoredSale | null;
  after: StoredSale;
};
export type RevisionPage = {
  items: SaleRevision[];
  next_cursor: string | null;
};
export const validReason = (value: unknown): value is string =>
  typeof value === "string" && /\S/u.test(value) && [...value].length <= 500;
const money = (v: unknown): v is number =>
  Number.isSafeInteger(v) &&
  (v as number) >= 0 &&
  (v as number) <= 9_999_999_999;
const timestamp = (v: unknown): v is string =>
  typeof v === "string" &&
  /^\d{4}-\d{2}-\d{2}T/.test(v) &&
  Number.isFinite(Date.parse(v));
export function saleHead(
  v: unknown,
): v is Omit<StoredSale, "lines"> & Record<string, unknown> {
  return (
    object(v) &&
    typeof v.id === "string" &&
    productId.test(v.id) &&
    validSaleDate(v.sale_date) &&
    v.currency === "JPY" &&
    (v.status === "confirmed" || v.status === "cancelled") &&
    Number.isInteger(v.version) &&
    (v.version as number) >= 1 &&
    (v.version as number) <= 2_147_483_647 &&
    money(v.total_amount_yen) &&
    timestamp(v.created_at) &&
    timestamp(v.updated_at)
  );
}
export function isStoredSale(v: unknown): v is StoredSale {
  if (!saleHead(v) || !object(v) || !Array.isArray(v.lines)) return false;
  const body = {
    sale_date: v.sale_date,
    lines: v.lines.map((line: unknown) =>
      object(line)
        ? {
            product_id: line.product_id,
            unit_price_yen: line.unit_price_yen,
            quantity: line.quantity,
          }
        : null,
    ),
  };
  return (
    validSaleWrite(body, "9999-12-31") &&
    registeredSale({ ...v, status: "confirmed", version: 1 }, body)
  );
}
export const pageCursor = (v: unknown): v is string | null =>
  v === null || (typeof v === "string" && v.length > 0 && v.length <= 4096);
export function isSalePage(v: unknown): v is SalePage {
  if (
    !object(v) ||
    !Array.isArray(v.items) ||
    v.items.length > 10 ||
    !pageCursor(v.next_cursor)
  )
    return false;
  const seen = new Set<string>();
  let previous: SaleSummary | undefined;
  for (const item of v.items) {
    if (
      !saleHead(item) ||
      !object(item) ||
      !money(item.matched_amount_yen) ||
      item.matched_amount_yen > item.total_amount_yen ||
      !Number.isSafeInteger(item.matched_quantity) ||
      (item.matched_quantity as number) < 1 ||
      (item.matched_quantity as number) > 499950 ||
      seen.has(item.id.toLowerCase())
    )
      return false;
    const row = item as SaleSummary;
    if (
      previous &&
      (row.sale_date > previous.sale_date ||
        (row.sale_date === previous.sale_date &&
          row.id.toLowerCase() >= previous.id.toLowerCase()))
    )
      return false;
    seen.add(row.id.toLowerCase());
    previous = row;
  }
  return true;
}
export function isRevisionPage(v: unknown, saleId: string): v is RevisionPage {
  if (
    !object(v) ||
    !Array.isArray(v.items) ||
    v.items.length > 10 ||
    !pageCursor(v.next_cursor)
  )
    return false;
  let previous = 0;
  for (const r of v.items) {
    if (
      !object(r) ||
      r.sale_id !== saleId ||
      !isStoredSale(r.after) ||
      r.after.id !== saleId ||
      r.version !== r.after.version ||
      (r.version as number) <= previous ||
      typeof r.actor_id !== "string" ||
      !r.actor_id.length ||
      [...r.actor_id].length > 128 ||
      !timestamp(r.occurred_at)
    )
      return false;
    if (r.operation === "created") {
      if (
        r.version !== 1 ||
        r.reason !== null ||
        r.before !== null ||
        r.after.status !== "confirmed"
      )
        return false;
    } else {
      if (
        !["corrected", "cancelled"].includes(String(r.operation)) ||
        !validReason(r.reason) ||
        !isStoredSale(r.before) ||
        r.before.id !== saleId ||
        r.before.version + 1 !== r.after.version ||
        r.before.status !== "confirmed" ||
        r.after.status !==
          (r.operation === "cancelled" ? "cancelled" : "confirmed")
      )
        return false;
      if (
        r.operation === "cancelled" &&
        (r.before.sale_date !== r.after.sale_date ||
          r.before.total_amount_yen !== r.after.total_amount_yen ||
          JSON.stringify(r.before.lines) !== JSON.stringify(r.after.lines))
      )
        return false;
    }
    previous = r.version as number;
  }
  return true;
}
export function snapshotMatches(sale: StoredSale, etag: unknown) {
  return (
    typeof etag === "string" && validEtag(etag) && etag === `"v${sale.version}"`
  );
}
