import { importWrite } from "@/lib/import-proxy";
import { withWebSession } from "@/lib/web-session";
export async function POST(request: Request) {
  return withWebSession(request, async (fetcher) =>
    importWrite(request, process.env.API_BASE_URL, false, fetcher),
  );
}
