import { authenticatedFetch } from "./web-session";
import "server-only";
import { ApiError } from "./api-client";
import { SaleApiError } from "./sale-client";
import { createSaleManagementClient } from "./sale-management-client";
export async function readSales<T>(
  read: (api: ReturnType<typeof createSaleManagementClient>) => Promise<T>,
): Promise<
  { ok: true; data: T } | { ok: false; code: string; requestId?: string }
> {
  try {
    return {
      ok: true,
      data: await read(
        createSaleManagementClient(
          process.env.API_BASE_URL,
          await authenticatedFetch(),
        ),
      ),
    };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    return {
      ok: false,
      code: error instanceof SaleApiError ? error.code : "UNAVAILABLE",
      requestId: error.requestId,
    };
  }
}
