import {
  object,
  productCode,
  productId,
  validName,
  validPrice,
} from "./product-input.ts";

export const MAX_SALE_AMOUNT = 9_999_999_999n;
export type SaleCreate = {
  sale_date: string;
  lines: { product_id: string; unit_price_yen: number; quantity: number }[];
};
export type SaleDraftLine = {
  key: number;
  productId: string;
  price: string;
  quantity: string;
};
export type SaleErrors = {
  date?: string;
  lines?: string;
  amount?: string;
  fields: Record<
    number,
    { product?: string; price?: string; quantity?: string }
  >;
};
export type Sale = {
  id: string;
  sale_date: string;
  currency: "JPY";
  status: "confirmed";
  version: 1;
  total_amount_yen: number;
  created_at: string;
  updated_at: string;
  lines: {
    line_id: string;
    line_no: number;
    product_id: string;
    product_code: string;
    product_name: string;
    unit_price_yen: number;
    quantity: number;
    line_amount_yen: number;
  }[];
};
export function japanDate(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (kind: string) => parts.find((p) => p.type === kind)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}
export function validSaleDate(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) ||
    value.startsWith("0000-")
  )
    return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}
const priceText = (value: string) => /^(0|[1-9][0-9]{0,6})$/.test(value);
const quantityText = (value: string) => /^[1-9][0-9]{0,3}$/.test(value);
export function salePreview(lines: SaleDraftLine[]) {
  const amounts = lines.map((line) =>
    productId.test(line.productId) &&
    priceText(line.price) &&
    quantityText(line.quantity)
      ? BigInt(line.price) * BigInt(line.quantity)
      : null,
  );
  const total =
    amounts.length > 0 && amounts.every((v) => v !== null)
      ? amounts.reduce<bigint>((sum, value) => sum + (value ?? 0n), 0n)
      : null;
  return { amounts, total };
}
export function parseSaleForm(
  date: string,
  lines: SaleDraftLine[],
  today: string,
  activeIds: Set<string>,
):
  | { ok: true; body: SaleCreate; total: bigint }
  | { ok: false; errors: SaleErrors } {
  const errors: SaleErrors = { fields: {} };
  if (!validSaleDate(date)) errors.date = "実在する計上日を入力してください。";
  else if (date > today)
    errors.date = "計上日は日本時間の本日以前にしてください。";
  if (lines.length < 1 || lines.length > 50)
    errors.lines = "明細は1〜50件で入力してください。";
  for (const line of lines) {
    const fields: SaleErrors["fields"][number] = {};
    if (!productId.test(line.productId) || !activeIds.has(line.productId))
      fields.product = "有効な商品を選択してください。";
    if (!priceText(line.price))
      fields.price = "0〜9,999,999の整数円を入力してください。";
    if (!quantityText(line.quantity))
      fields.quantity = "1〜9,999の整数数量を入力してください。";
    if (Object.keys(fields).length) errors.fields[line.key] = fields;
  }
  const { total } = salePreview(lines);
  if (total !== null && total > MAX_SALE_AMOUNT)
    errors.amount = "売上合計は9,999,999,999円以下にしてください。";
  if (
    errors.date ||
    errors.lines ||
    errors.amount ||
    Object.keys(errors.fields).length ||
    total === null
  )
    return { ok: false, errors };
  return {
    ok: true,
    body: {
      sale_date: date,
      lines: lines.map((line) => ({
        product_id: line.productId,
        unit_price_yen: Number(line.price),
        quantity: Number(line.quantity),
      })),
    },
    total,
  };
}
export function validSaleWrite(
  value: unknown,
  today: string,
): value is SaleCreate {
  if (
    !object(value) ||
    Object.keys(value).length !== 2 ||
    !validSaleDate(value.sale_date) ||
    value.sale_date > today ||
    !Array.isArray(value.lines) ||
    value.lines.length < 1 ||
    value.lines.length > 50
  )
    return false;
  let total = 0n;
  for (const line of value.lines) {
    if (
      !object(line) ||
      Object.keys(line).length !== 3 ||
      typeof line.product_id !== "string" ||
      !productId.test(line.product_id) ||
      !validPrice(line.unit_price_yen) ||
      !Number.isInteger(line.quantity) ||
      (line.quantity as number) < 1 ||
      (line.quantity as number) > 9999
    )
      return false;
    total += BigInt(line.unit_price_yen) * BigInt(line.quantity as number);
  }
  return total <= MAX_SALE_AMOUNT;
}

/** A successful registration must match the requested money and line order. */
export function registeredSale(
  value: unknown,
  expected: SaleCreate,
): value is Sale {
  if (
    !object(value) ||
    typeof value.id !== "string" ||
    !productId.test(value.id) ||
    value.sale_date !== expected.sale_date ||
    value.currency !== "JPY" ||
    value.status !== "confirmed" ||
    value.version !== 1 ||
    !Number.isSafeInteger(value.total_amount_yen) ||
    (value.total_amount_yen as number) < 0 ||
    BigInt(value.total_amount_yen as number) > MAX_SALE_AMOUNT ||
    ![value.created_at, value.updated_at].every(
      (v) =>
        typeof v === "string" &&
        /^\d{4}-\d{2}-\d{2}T/.test(v) &&
        Number.isFinite(Date.parse(v)),
    ) ||
    !Array.isArray(value.lines) ||
    value.lines.length !== expected.lines.length
  )
    return false;
  const ids = new Set<string>();
  let total = 0n;
  for (const [i, line] of value.lines.entries()) {
    const sent = expected.lines[i];
    if (
      !object(line) ||
      typeof line.line_id !== "string" ||
      !productId.test(line.line_id) ||
      ids.has(line.line_id) ||
      line.line_no !== i + 1 ||
      line.product_id !== sent.product_id.toLowerCase() ||
      line.unit_price_yen !== sent.unit_price_yen ||
      line.quantity !== sent.quantity ||
      typeof line.product_code !== "string" ||
      !productCode.test(line.product_code) ||
      !validName(line.product_name) ||
      !Number.isSafeInteger(line.line_amount_yen)
    )
      return false;
    const amount = BigInt(sent.unit_price_yen) * BigInt(sent.quantity);
    if (BigInt(line.line_amount_yen as number) !== amount) return false;
    ids.add(line.line_id);
    total += amount;
  }
  return total === BigInt(value.total_amount_yen as number);
}
