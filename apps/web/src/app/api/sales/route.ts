import "server-only";
import { saleWrite } from "@/lib/sale-proxy";

export async function POST(request: Request) {
  return saleWrite(request, process.env.API_BASE_URL);
}
