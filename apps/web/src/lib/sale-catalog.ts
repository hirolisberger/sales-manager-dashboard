import type { Product } from "./product-input.ts";

export class CatalogError extends Error {
  constructor() {
    super("有効な商品候補をすべて取得できませんでした。");
  }
}
export async function readSaleCatalog(
  read: (
    cursor?: string,
  ) => Promise<{ items: Product[]; next_cursor: string | null }>,
  activeOnly = true,
): Promise<Product[]> {
  const items: Product[] = [];
  const ids = new Set<string>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  // A full last page can have one extra empty page; never silently truncate.
  for (let page = 0; page < 11; page++) {
    const result = await read(cursor);
    for (const item of result.items) {
      if ((activeOnly && !item.is_active) || ids.has(item.id))
        throw new CatalogError();
      ids.add(item.id);
      items.push(item);
      if (items.length > 1000) throw new CatalogError();
    }
    if (result.next_cursor === null) return items;
    if (cursors.has(result.next_cursor)) throw new CatalogError();
    cursors.add(result.next_cursor);
    cursor = result.next_cursor;
  }
  throw new CatalogError();
}
