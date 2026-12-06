import { object, productId } from "./product-input.ts";
import {
  dashboardQuery,
  type ReportTotals,
  validTotals,
} from "./report-input.ts";
export const MAX_CSV_BYTES = 2 * 1024 * 1024;
export type ExportCriteria = {
  start_date: string;
  end_date: string;
  product_id?: string;
};
export type ExportJob = ReportTotals & {
  job_id: string;
  status: "completed";
  criteria: ExportCriteria;
  created_at: string;
  completed_at: string;
  expires_at: string;
  download_url: string;
  filename: string;
  row_count: number;
  byte_size: number;
  sha256: string;
};
export function exportQuery(
  params: Record<string, string | string[] | undefined>,
  today: string,
): { ok: true; criteria: ExportCriteria } | { ok: false; message: string } {
  if (
    Object.keys(params).some(
      (k) => !["start_date", "end_date", "product_id"].includes(k),
    )
  )
    return { ok: false, message: "CSVの出力条件を確認してください。" };
  const parsed = dashboardQuery(params, today);
  if (!parsed.ok) return parsed;
  const { start_date, end_date, product_id } = parsed.query;
  return {
    ok: true,
    criteria: { start_date, end_date, ...(product_id ? { product_id } : {}) },
  };
}
export function validCriteria(v: unknown): v is ExportCriteria {
  if (
    !object(v) ||
    Object.keys(v).some(
      (k) => !["start_date", "end_date", "product_id"].includes(k),
    ) ||
    typeof v.start_date !== "string" ||
    typeof v.end_date !== "string" ||
    (v.product_id !== undefined &&
      (typeof v.product_id !== "string" ||
        !productId.test(v.product_id) ||
        v.product_id !== v.product_id.toLowerCase()))
  )
    return false;
  const parsed = exportQuery(v as Record<string, string>, "2000-01-01");
  return parsed.ok;
}
export function sameCriteria(a: ExportCriteria, b: ExportCriteria) {
  return (
    a.start_date === b.start_date &&
    a.end_date === b.end_date &&
    a.product_id === b.product_id
  );
}
const stamp = (v: unknown): v is string =>
  typeof v === "string" &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(Date.parse(v)).toISOString().slice(0, 19) === v.slice(0, 19);
export function validExportJob(
  v: unknown,
  criteria?: ExportCriteria,
): v is ExportJob {
  if (
    !object(v) ||
    !validTotals(v) ||
    Object.keys(v).length !== 14 ||
    Object.keys(v).some(
      (k) =>
        ![
          "job_id",
          "status",
          "criteria",
          "created_at",
          "completed_at",
          "expires_at",
          "download_url",
          "filename",
          "row_count",
          "byte_size",
          "sha256",
          "amount_yen",
          "sale_count",
          "quantity",
        ].includes(k),
    )
  )
    return false;
  if (
    typeof v.job_id !== "string" ||
    !productId.test(v.job_id) ||
    v.job_id !== v.job_id.toLowerCase() ||
    v.status !== "completed" ||
    !validCriteria(v.criteria) ||
    (criteria && !sameCriteria(v.criteria, criteria)) ||
    !stamp(v.created_at) ||
    !stamp(v.completed_at) ||
    !stamp(v.expires_at) ||
    Date.parse(v.created_at) > Date.parse(v.completed_at) ||
    Date.parse(v.expires_at) - Date.parse(v.completed_at) !== 86400000 ||
    v.download_url !== `/exports/${v.job_id}/download` ||
    v.filename !== `sales-${v.job_id}.csv` ||
    !Number.isSafeInteger(v.row_count) ||
    (v.row_count as number) < v.sale_count ||
    (v.row_count as number) > 10000 ||
    (v.row_count as number) > v.quantity ||
    !Number.isSafeInteger(v.byte_size) ||
    (v.byte_size as number) < 1 ||
    (v.byte_size as number) > MAX_CSV_BYTES ||
    typeof v.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(v.sha256)
  )
    return false;
  return v.sale_count !== 0 || v.row_count === 0;
}
export async function csvBytes(
  response: Response,
  size: number,
  digest: string,
): Promise<Uint8Array> {
  if (
    response.status !== 200 ||
    response.headers.get("content-type")?.toLowerCase() !==
      "text/csv; charset=utf-8" ||
    response.headers.get("x-export-sha256") !== digest
  )
    throw new Error("Invalid CSV response");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing CSV body");
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_CSV_BYTES || length > size)
        throw new Error("CSV too large");
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel();
    throw error;
  } finally {
    reader.releaseLock();
  }
  const data = new Uint8Array(length);
  let offset = 0;
  for (const c of chunks) {
    data.set(c, offset);
    offset += c.length;
  }
  const hash = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", data)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  if (
    length !== size ||
    hash !== digest ||
    data[0] !== 239 ||
    data[1] !== 187 ||
    data[2] !== 191
  )
    throw new Error("CSV integrity mismatch");
  return data;
}
