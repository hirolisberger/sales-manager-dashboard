import { withWebSession } from "@/lib/web-session";
import "server-only";
import { productWrite } from "@/lib/product-proxy";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  return withWebSession(request, async (fetcher) =>
    productWrite(request, id, process.env.API_BASE_URL, fetcher),
  );
}
