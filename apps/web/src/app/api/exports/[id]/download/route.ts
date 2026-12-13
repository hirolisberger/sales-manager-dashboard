import { exportDownload } from "@/lib/export-proxy";
import { withWebSession } from "@/lib/web-session";
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return withWebSession(request, async (fetcher) =>
    exportDownload(
      request,
      (await params).id,
      process.env.API_BASE_URL,
      fetcher,
    ),
  );
}
