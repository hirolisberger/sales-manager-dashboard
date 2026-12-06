import { saleChangeWrite } from "@/lib/sale-change-proxy";
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return saleChangeWrite(
    request,
    (await params).id,
    process.env.API_BASE_URL,
    true,
  );
}
