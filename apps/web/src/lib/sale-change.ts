import { object, productId } from "./product-input.ts";
import {
  parseSaleForm,
  type SaleCreate,
  type SaleDraftLine,
  type SaleErrors,
  validSaleWrite,
} from "./sale-input.ts";
import {
  type SaleSnapshot,
  type StoredSale,
  validReason,
} from "./sale-record.ts";
export type CorrectionLine = SaleCreate["lines"][number] & { line_id?: string };
export type SaleCorrection = {
  sale_date: string;
  lines: CorrectionLine[];
  reason: string;
};
export type EditLine = SaleDraftLine & { lineId?: string };
export function validCorrection(
  v: unknown,
  today: string,
): v is SaleCorrection {
  if (
    !object(v) ||
    Object.keys(v).length !== 3 ||
    !validReason(v.reason) ||
    !Array.isArray(v.lines)
  )
    return false;
  const ids = new Set<string>();
  for (const line of v.lines) {
    if (
      !object(line) ||
      Object.keys(line).some(
        (k) =>
          !["product_id", "unit_price_yen", "quantity", "line_id"].includes(k),
      )
    )
      return false;
    if ("line_id" in line) {
      if (
        typeof line.line_id !== "string" ||
        !productId.test(line.line_id) ||
        ids.has(line.line_id.toLowerCase())
      )
        return false;
      ids.add(line.line_id.toLowerCase());
    }
  }
  return validSaleWrite(
    {
      sale_date: v.sale_date,
      lines: v.lines.map((l) => ({
        product_id: l.product_id,
        unit_price_yen: l.unit_price_yen,
        quantity: l.quantity,
      })),
    },
    today,
  );
}
export function correctionForm(
  date: string,
  lines: EditLine[],
  today: string,
  activeIds: Set<string>,
  snapshot: SaleSnapshot,
  reason: string,
):
  | { ok: true; body: SaleCorrection }
  | { ok: false; errors: SaleErrors; reason?: string } {
  const allowed = new Set([
    ...activeIds,
    ...snapshot.sale.lines.map((l) => l.product_id),
  ]);
  const parsed = parseSaleForm(date, lines, today, allowed);
  const errors: SaleErrors = parsed.ok ? { fields: {} } : parsed.errors;
  for (const line of lines) {
    const old = snapshot.sale.lines.find((l) => l.line_id === line.lineId);
    if (!activeIds.has(line.productId) && old?.product_id !== line.productId)
      errors.fields[line.key] = {
        ...errors.fields[line.key],
        product: "新しい明細には有効な商品を選択してください。",
      };
  }
  const reasonError = validReason(reason)
    ? undefined
    : "空白だけでない理由を1〜500文字で入力してください。";
  if (!parsed.ok || Object.keys(errors.fields).length || reasonError)
    return { ok: false, errors, reason: reasonError };
  return {
    ok: true,
    body: {
      ...parsed.body,
      lines: parsed.body.lines.map((l, i) => ({
        ...l,
        ...(lines[i].lineId ? { line_id: lines[i].lineId } : {}),
      })),
      reason,
    },
  };
}
export function changeMatches(
  sale: StoredSale,
  id: string,
  version: number,
  body: SaleCorrection | { reason: string },
  cancel: boolean,
) {
  if (
    sale.id !== id ||
    sale.version !== version + 1 ||
    sale.status !== (cancel ? "cancelled" : "confirmed")
  )
    return false;
  if (cancel) return true;
  if (
    !("lines" in body) ||
    sale.sale_date !== body.sale_date ||
    sale.lines.length !== body.lines.length
  )
    return false;
  return sale.lines.every((line, i) => {
    const sent = body.lines[i];
    return (
      line.product_id === sent.product_id.toLowerCase() &&
      line.quantity === sent.quantity &&
      line.unit_price_yen === sent.unit_price_yen &&
      (!sent.line_id || line.line_id === sent.line_id.toLowerCase())
    );
  });
}
