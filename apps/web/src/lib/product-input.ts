export const productCode = /^[A-Z0-9][A-Z0-9_-]{0,31}$/;
export const productId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const maxPrice = 9_999_999;
export type ProductCreate = {
  code: string;
  name: string;
  default_unit_price_yen: number;
};
export type ProductPatch = Partial<Omit<ProductCreate, "code">> & {
  is_active?: boolean;
};
export type Product = ProductCreate & {
  id: string;
  is_active: boolean;
  version: number;
  created_at: string;
  updated_at: string;
};
export type ProductSnapshot = { product: Product; etag: string };
export type ActiveFilter = "all" | "true" | "false";
export type FieldErrors = Partial<Record<"code" | "name" | "price", string>>;
export const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
export function validName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    [...value].length >= 1 &&
    [...value].length <= 100 &&
    /\S/u.test(value)
  );
}
export function validPrice(value: unknown): value is number {
  return (
    Number.isSafeInteger(value) &&
    (value as number) >= 0 &&
    (value as number) <= maxPrice
  );
}
export function validEtag(value: string | null): value is string {
  return (
    value !== null &&
    /^"v[1-9][0-9]{0,9}"$/.test(value) &&
    Number(value.slice(2, -1)) <= 2_147_483_647
  );
}
export function validWrite(
  value: unknown,
  patch: boolean,
): value is ProductCreate | ProductPatch {
  if (!object(value)) return false;
  const allowed = patch
    ? ["name", "default_unit_price_yen", "is_active"]
    : ["code", "name", "default_unit_price_yen"];
  const keys = Object.keys(value);
  return (
    keys.length > 0 &&
    keys.every((k) => allowed.includes(k)) &&
    (patch || allowed.every((k) => k in value)) &&
    (!("code" in value) ||
      (typeof value.code === "string" && productCode.test(value.code))) &&
    (!("name" in value) || validName(value.name)) &&
    (!("default_unit_price_yen" in value) ||
      validPrice(value.default_unit_price_yen)) &&
    (!("is_active" in value) || typeof value.is_active === "boolean")
  );
}
export function parseProductForm(
  code: string,
  name: string,
  price: string,
  patch: boolean,
): { ok: true; data: ProductCreate } | { ok: false; errors: FieldErrors } {
  const errors: FieldErrors = {};
  if (!patch && !productCode.test(code))
    errors.code =
      "大文字英数字で始まる1〜32文字（英数字・ハイフン・_）で入力してください。";
  if (!validName(name))
    errors.name = "空白だけでない1〜100文字で入力してください。";
  if (!/^(0|[1-9][0-9]{0,6})$/.test(price))
    errors.price =
      "0〜9,999,999の整数円で入力してください。小数・符号・指数表記は使えません。";
  return Object.keys(errors).length
    ? { ok: false, errors }
    : { ok: true, data: { code, name, default_unit_price_yen: Number(price) } };
}

/** UI list conditions are fixed to ten rows; a changed filter starts at page one. */
export function productQuery(
  params: Record<string, string | string[] | undefined>,
): { ok: true; active: ActiveFilter; cursor?: string } | { ok: false } {
  if (
    Object.keys(params).some(
      (k) => !["active", "cursor", "saved"].includes(k),
    ) ||
    Object.values(params).some((v) => Array.isArray(v))
  )
    return { ok: false };
  const active = params.active ?? "all";
  if (active !== "all" && active !== "true" && active !== "false")
    return { ok: false };
  const cursor = params.cursor;
  if (
    cursor !== undefined &&
    (typeof cursor !== "string" || !cursor || cursor.length > 4096)
  )
    return { ok: false };
  return { ok: true, active, ...(cursor ? { cursor: cursor as string } : {}) };
}
