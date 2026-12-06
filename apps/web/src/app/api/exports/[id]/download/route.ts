import { exportDownload } from "@/lib/export-proxy";
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return exportDownload(request, (await params).id, process.env.API_BASE_URL);
}
