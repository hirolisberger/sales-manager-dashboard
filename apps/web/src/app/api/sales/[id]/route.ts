import { saleChangeWrite } from "@/lib/sale-change-proxy";
import { withWebSession } from "@/lib/web-session";
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return withWebSession(request, async (fetcher) =>
    saleChangeWrite(
      request,
      (await params).id,
      process.env.API_BASE_URL,
      false,
      fetcher,
    ),
  );
}
