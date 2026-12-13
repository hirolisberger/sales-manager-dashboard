import { authenticatedFetch } from "./web-session";
import "server-only";
import { ApiError } from "./api-client";
import { createReportClient, ReportApiError } from "./report-client";
import type { DashboardQuery } from "./report-input";
export async function readReports(query: DashboardQuery) {
  try {
    return {
      ok: true as const,
      data: await createReportClient(
        process.env.API_BASE_URL,
        await authenticatedFetch(),
      ).load(query),
    };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    return {
      ok: false as const,
      code: error instanceof ReportApiError ? error.code : "UNAVAILABLE",
      requestId: error.requestId,
    };
  }
}
