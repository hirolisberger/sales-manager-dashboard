import { authenticatedFetch } from "./web-session";
import "server-only";
import { ApiError } from "./api-client";
import { createProductClient } from "./product-client";
import { CatalogError, readSaleCatalog } from "./sale-catalog";
export async function saleChoices(activeOnly = true) {
  const fetcher = await authenticatedFetch();
  const deadline = Date.now() + 10000;
  try {
    return {
      ok: true as const,
      products: await readSaleCatalog((cursor) => {
        const left = deadline - Date.now();
        if (left < 1) throw new CatalogError();
        const api = createProductClient(
          process.env.API_BASE_URL,
          fetcher,
          Math.min(5000, left),
        );
        return activeOnly
          ? api.listActiveOptions(cursor)
          : api.listOptions(cursor);
      }, activeOnly),
    };
  } catch (error) {
    if (!(error instanceof ApiError) && !(error instanceof CatalogError))
      throw error;
    return {
      ok: false as const,
      requestId: error instanceof ApiError ? error.requestId : undefined,
    };
  }
}
