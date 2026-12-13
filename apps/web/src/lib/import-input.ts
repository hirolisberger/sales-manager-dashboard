import { object, productId } from "./product-input.ts";
export const importByteLimit = 65536;
const hash = (v: unknown): v is string =>
  typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const external = (v: unknown): v is string =>
  typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v);
const integer = (v: unknown, min: number, max: number): v is number =>
  Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;
const keys = (v: Record<string, unknown>, names: string[]) =>
  Object.keys(v).length === names.length &&
  names.every((n) => Object.hasOwn(v, n));
export type ImportPreview = {
  valid: boolean;
  source_sha256: string;
  preview_hash: string | null;
  row_count: number;
  sale_count: number;
  created_sale_count: number;
  duplicate_sale_count: number;
  amount_yen: number;
  quantity: number;
  errors: { row: number; column: string; code: string; message: string }[];
  errors_truncated: boolean;
  groups: {
    external_sale_id: string;
    sale_date: string;
    row_count: number;
    amount_yen: number;
    is_duplicate: boolean;
  }[];
};
export type ImportResult = {
  import_id: string;
  source_sha256: string;
  imported_at: string;
  row_count: number;
  sale_count: number;
  created_sale_count: number;
  duplicate_sale_count: number;
  amount_yen: number;
  quantity: number;
  items: {
    external_sale_id: string;
    sale_id: string;
    status: "created" | "duplicate";
    row_count: number;
  }[];
};
export function validImportBody(
  v: unknown,
  commit: boolean,
): v is { csv_text: string; preview_hash?: string } {
  return (
    object(v) &&
    keys(v, commit ? ["csv_text", "preview_hash"] : ["csv_text"]) &&
    typeof v.csv_text === "string" &&
    v.csv_text.length > 0 &&
    new TextEncoder().encode(v.csv_text).byteLength <= importByteLimit &&
    (!commit || hash(v.preview_hash))
  );
}
function counts(v: Record<string, unknown>, min: number) {
  return (
    integer(v.row_count, min, 20) &&
    integer(v.sale_count, min, 5) &&
    integer(v.created_sale_count, 0, 5) &&
    integer(v.duplicate_sale_count, 0, 5) &&
    v.sale_count ===
      (v.created_sale_count as number) + (v.duplicate_sale_count as number) &&
    integer(v.amount_yen, 0, 49999999995) &&
    integer(v.quantity, 0, 199980) &&
    (v.created_sale_count !== 0 || (v.amount_yen === 0 && v.quantity === 0))
  );
}
export function validPreview(v: unknown): v is ImportPreview {
  if (
    !object(v) ||
    !keys(v, [
      "valid",
      "source_sha256",
      "preview_hash",
      "row_count",
      "sale_count",
      "created_sale_count",
      "duplicate_sale_count",
      "amount_yen",
      "quantity",
      "errors",
      "errors_truncated",
      "groups",
    ]) ||
    typeof v.valid !== "boolean" ||
    !hash(v.source_sha256) ||
    typeof v.errors_truncated !== "boolean" ||
    !counts(v, v.valid ? 1 : 0) ||
    !Array.isArray(v.errors) ||
    v.errors.length > 50 ||
    !v.errors.every(
      (e) =>
        object(e) &&
        keys(e, ["row", "column", "code", "message"]) &&
        integer(e.row, 1, 22) &&
        [
          "file",
          "external_sale_id",
          "sale_date",
          "product_code",
          "unit_price_yen",
          "quantity",
        ].includes(String(e.column)) &&
        typeof e.code === "string" &&
        /^[A-Z_]{1,40}$/.test(e.code) &&
        typeof e.message === "string" &&
        e.message.length > 0 &&
        e.message.length <= 200,
    ) ||
    !Array.isArray(v.groups) ||
    v.groups.length > 5
  )
    return false;
  if (!v.valid)
    return (
      v.preview_hash === null &&
      v.errors.length > 0 &&
      v.groups.length === 0 &&
      v.row_count === 0 &&
      v.sale_count === 0
    );
  if (
    !hash(v.preview_hash) ||
    v.errors.length ||
    v.errors_truncated ||
    v.groups.length !== v.sale_count
  )
    return false;
  if (
    !v.groups.every(
      (g) =>
        object(g) &&
        keys(g, [
          "external_sale_id",
          "sale_date",
          "row_count",
          "amount_yen",
          "is_duplicate",
        ]) &&
        external(g.external_sale_id) &&
        typeof g.sale_date === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(g.sale_date) &&
        integer(g.row_count, 1, 20) &&
        integer(g.amount_yen, 0, 9999999999) &&
        typeof g.is_duplicate === "boolean",
    )
  )
    return false;
  const groups = v.groups as ImportPreview["groups"];
  return (
    new Set(groups.map((g) => g.external_sale_id)).size === groups.length &&
    groups.reduce((n, g) => n + g.row_count, 0) === v.row_count &&
    groups.filter((g) => g.is_duplicate).length === v.duplicate_sale_count &&
    groups
      .filter((g) => !g.is_duplicate)
      .reduce((n, g) => n + g.amount_yen, 0) === v.amount_yen
  );
}
export function validImportResult(v: unknown): v is ImportResult {
  if (
    !object(v) ||
    !keys(v, [
      "import_id",
      "source_sha256",
      "imported_at",
      "row_count",
      "sale_count",
      "created_sale_count",
      "duplicate_sale_count",
      "amount_yen",
      "quantity",
      "items",
    ]) ||
    typeof v.import_id !== "string" ||
    !productId.test(v.import_id) ||
    !hash(v.source_sha256) ||
    typeof v.imported_at !== "string" ||
    !v.imported_at.endsWith("Z") ||
    !Number.isFinite(Date.parse(v.imported_at)) ||
    !counts(v, 1) ||
    !Array.isArray(v.items) ||
    v.items.length !== v.sale_count ||
    !v.items.every(
      (i) =>
        object(i) &&
        keys(i, ["external_sale_id", "sale_id", "status", "row_count"]) &&
        external(i.external_sale_id) &&
        typeof i.sale_id === "string" &&
        productId.test(i.sale_id) &&
        ["created", "duplicate"].includes(String(i.status)) &&
        integer(i.row_count, 1, 20),
    )
  )
    return false;
  const items = v.items as ImportResult["items"];
  return (
    new Set(items.map((i) => i.external_sale_id)).size === items.length &&
    new Set(items.map((i) => i.sale_id)).size === items.length &&
    items.filter((i) => i.status === "created").length ===
      v.created_sale_count &&
    items.reduce((n, i) => n + i.row_count, 0) === v.row_count
  );
}
export async function importFile(file: {
  size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}): Promise<string> {
  if (file.size === 0 || file.size > importByteLimit)
    throw new Error("CSVは空でない64KiB以内のファイルを選んでください。");
  const buffer = await file.arrayBuffer();
  if (buffer.byteLength > importByteLimit)
    throw new Error("CSVは64KiB以内にしてください。");
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      buffer,
    );
  } catch {
    throw new Error(
      "UTF-8形式のCSVを選んでください。Shift_JISには対応していません。",
    );
  }
}
