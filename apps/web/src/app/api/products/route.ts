import { withWebSession } from "@/lib/web-session";
import "server-only";
import { productWrite } from "@/lib/product-proxy";

export async function POST(request: Request) {
  return withWebSession(request, async (fetcher) =>
    productWrite(request, undefined, process.env.API_BASE_URL, fetcher),
  );
}
