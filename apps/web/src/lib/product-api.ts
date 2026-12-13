import { authenticatedFetch } from "./web-session";
import "server-only";
import { ApiError } from "./api-client";
import { createProductClient, ProductApiError } from "./product-client";

export async function readProducts<T>(
  read: (client: ReturnType<typeof createProductClient>) => Promise<T>,
): Promise<
  { ok: true; data: T } | { ok: false; code: string; requestId?: string }
> {
  try {
    return {
      ok: true,
      data: await read(
        createProductClient(
          process.env.API_BASE_URL,
          await authenticatedFetch(),
        ),
      ),
    };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    return {
      ok: false,
      code: error instanceof ProductApiError ? error.code : "UNAVAILABLE",
      requestId: error.requestId,
    };
  }
}
