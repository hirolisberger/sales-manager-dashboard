import { withWebSession } from "@/lib/web-session";
import "server-only";
import { saleWrite } from "@/lib/sale-proxy";

export async function POST(request: Request) {
  return withWebSession(request, async (fetcher) =>
    saleWrite(request, process.env.API_BASE_URL, fetcher),
  );
}
