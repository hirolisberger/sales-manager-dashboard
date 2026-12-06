import { object, productId } from "./product-input.ts";
import { saleSearch } from "./sale-search.ts";
export type DashboardQuery = {
  start_date: string;
  end_date: string;
  product_id: string;
  group_by: "day" | "month";
};
export type ReportTotals = {
  amount_yen: number;
  sale_count: number;
  quantity: number;
};
export type SalesReport = ReportTotals & {
  start_date: string;
  end_date: string;
  group_by: "day" | "month";
  rows: (ReportTotals & { bucket: string })[];
};
export type ProductReport = ReportTotals & {
  start_date: string;
  end_date: string;
  rows: (ReportTotals & { product_id: string })[];
};
export function dashboardQuery(
  params: Record<string, string | string[] | undefined>,
  today: string,
): { ok: true; query: DashboardQuery } | { ok: false; message: string } {
  if (
    Object.entries(params).some(
      ([k, v]) =>
        !["start_date", "end_date", "product_id", "group_by"].includes(k) ||
        Array.isArray(v),
    )
  )
    return { ok: false, message: "集計条件の指定を確認してください。" };
  const group = params.group_by ?? "day";
  if (group !== "day" && group !== "month")
    return { ok: false, message: "集計単位は日別または月別を選んでください。" };
  const result = saleSearch(
    {
      start_date: params.start_date,
      end_date: params.end_date,
      product_id: params.product_id,
    },
    today,
  );
  if (!result.ok) return result;
  const { start_date, end_date, product_id } = result.query;
  return {
    ok: true,
    query: { start_date, end_date, product_id, group_by: group },
  };
}
export function reportParams(query: DashboardQuery, temporal = true) {
  const p = new URLSearchParams({
    start_date: query.start_date,
    end_date: query.end_date,
  });
  if (query.product_id) p.set("product_id", query.product_id);
  if (temporal) p.set("group_by", query.group_by);
  return p;
}
export function bucketKeys(query: DashboardQuery) {
  const keys = new Set<string>();
  const date = new Date(`${query.start_date}T00:00:00Z`);
  const end = new Date(`${query.end_date}T00:00:00Z`);
  for (; date <= end; date.setUTCDate(date.getUTCDate() + 1)) {
    const day = date.toISOString().slice(0, 10);
    keys.add(query.group_by === "day" ? day : day.slice(0, 7));
  }
  return [...keys];
}
const exactKeys = (v: Record<string, unknown>, keys: string[]) =>
  Object.keys(v).length === keys.length &&
  Object.keys(v).every((k) => keys.includes(k));
const integer = (v: unknown): v is number =>
  Number.isSafeInteger(v) && (v as number) >= 0;
export function validTotals(
  v: unknown,
): v is ReportTotals & Record<string, unknown> {
  if (
    !object(v) ||
    !integer(v.amount_yen) ||
    !integer(v.sale_count) ||
    !integer(v.quantity)
  )
    return false;
  return v.sale_count === 0
    ? v.amount_yen === 0 && v.quantity === 0
    : v.quantity >= v.sale_count;
}
function validHead(v: unknown, q: DashboardQuery) {
  return (
    object(v) &&
    validTotals(v) &&
    v.start_date === q.start_date &&
    v.end_date === q.end_date &&
    Array.isArray(v.rows)
  );
}
const sameSum = (
  rows: ReportTotals[],
  total: ReportTotals,
  key: keyof ReportTotals,
) =>
  rows.reduce((sum, row) => sum + BigInt(row[key]), 0n) === BigInt(total[key]);
export function validSalesReport(
  v: unknown,
  q: DashboardQuery,
): v is SalesReport {
  if (
    !validHead(v, q) ||
    !object(v) ||
    !validTotals(v) ||
    !Array.isArray(v.rows) ||
    !exactKeys(v, [
      "start_date",
      "end_date",
      "group_by",
      "amount_yen",
      "sale_count",
      "quantity",
      "rows",
    ]) ||
    v.group_by !== q.group_by ||
    v.rows.length > 366
  )
    return false;
  const keys = bucketKeys(q);
  if (v.rows.length !== keys.length) return false;
  for (const [i, row] of v.rows.entries())
    if (
      !object(row) ||
      !exactKeys(row, ["bucket", "amount_yen", "sale_count", "quantity"]) ||
      row.bucket !== keys[i] ||
      !validTotals(row)
    )
      return false;
  return (["amount_yen", "sale_count", "quantity"] as const).every((k) =>
    sameSum(v.rows as SalesReport["rows"], v, k),
  );
}
export function validProductReport(
  v: unknown,
  q: DashboardQuery,
): v is ProductReport {
  if (
    !validHead(v, q) ||
    !object(v) ||
    !validTotals(v) ||
    !Array.isArray(v.rows) ||
    !exactKeys(v, [
      "start_date",
      "end_date",
      "amount_yen",
      "sale_count",
      "quantity",
      "rows",
    ]) ||
    v.rows.length > 1000
  )
    return false;
  let previous = "";
  let counts = 0n;
  for (const row of v.rows) {
    if (
      !object(row) ||
      !exactKeys(row, ["product_id", "amount_yen", "sale_count", "quantity"]) ||
      typeof row.product_id !== "string" ||
      !productId.test(row.product_id) ||
      row.product_id !== row.product_id.toLowerCase() ||
      row.product_id <= previous ||
      !validTotals(row) ||
      row.sale_count === 0 ||
      row.sale_count > v.sale_count ||
      (q.product_id && row.product_id !== q.product_id)
    )
      return false;
    previous = row.product_id;
    counts += BigInt(row.sale_count);
  }
  if (
    counts < BigInt(v.sale_count) ||
    (v.sale_count === 0 && v.rows.length !== 0) ||
    (q.product_id && v.rows.length > 1)
  )
    return false;
  if (
    q.product_id &&
    v.rows.length === 1 &&
    (v.rows[0] as ReportTotals).sale_count !== v.sale_count
  )
    return false;
  return (
    sameSum(v.rows as ProductReport["rows"], v, "amount_yen") &&
    sameSum(v.rows as ProductReport["rows"], v, "quantity")
  );
}
export function matchingReports(time: SalesReport, products: ProductReport) {
  return (["amount_yen", "quantity", "sale_count"] as const).every(
    (k) => time[k] === products[k],
  );
}
/** Integer coordinates only; currency values themselves are never rounded. */
export function barHeight(amount: number, max: number) {
  return max === 0 || amount === 0
    ? 0
    : Math.max(1, Number((BigInt(amount) * 200n) / BigInt(max)));
}
