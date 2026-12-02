import "server-only";
import { productWrite } from "@/lib/product-proxy";

export async function POST(request: Request) {
  return productWrite(request, undefined, process.env.API_BASE_URL);
}
