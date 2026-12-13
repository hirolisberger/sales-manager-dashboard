import { importWrite } from "@/lib/import-proxy";
export async function POST(request: Request) {
  return importWrite(request, process.env.API_BASE_URL, false);
}
