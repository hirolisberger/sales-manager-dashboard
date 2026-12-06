import { exportWrite } from "@/lib/export-proxy";
export async function POST(request: Request) {
  return exportWrite(request, process.env.API_BASE_URL);
}
