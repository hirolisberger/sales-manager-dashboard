import "server-only";
import { productWrite } from "@/lib/product-proxy";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  return productWrite(request, id, process.env.API_BASE_URL);
}
