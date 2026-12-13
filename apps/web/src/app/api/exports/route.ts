import { exportWrite } from "@/lib/export-proxy";
import { withWebSession } from "@/lib/web-session";
export async function POST(request: Request) {
  return withWebSession(request, async (fetcher) =>
    exportWrite(request, process.env.API_BASE_URL, fetcher),
  );
}
