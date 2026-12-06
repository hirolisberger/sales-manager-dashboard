import { ApiError, apiOrigin } from "./api-client.ts";
import { object, productId } from "./product-input.ts";
import {
  type DashboardQuery,
  matchingReports,
  type ProductReport,
  reportParams,
  type SalesReport,
  validProductReport,
  validSalesReport,
} from "./report-input.ts";
export class ReportApiError extends ApiError {
  readonly code: string;
  constructor(
    kind: ApiError["kind"],
    status?: number,
    requestId?: string,
    code = "UNAVAILABLE",
  ) {
    super(kind, status, requestId);
    this.code = code;
  }
}
const codes = new Set([
  "VALIDATION_ERROR",
  "PERIOD_TOO_LONG",
  "REPORT_LIMIT_EXCEEDED",
  "QUERY_BUDGET_EXCEEDED",
  "REPORT_BUDGET_EXCEEDED",
  "REPORT_CHANGED",
]);
export function createReportClient(
  base: string | undefined,
  fetcher: typeof fetch = fetch,
  timeoutMs = 5000,
) {
  const origin = apiOrigin(base, timeoutMs);
  async function request<T>(
    path: string,
    valid: (v: unknown) => v is T,
  ): Promise<T> {
    const signal = AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await fetcher(new URL(path, origin), {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
        redirect: "error",
        signal,
      });
    } catch {
      throw new ReportApiError(signal.aborted ? "timeout" : "network");
    }
    const raw = response.headers.get("x-request-id"),
      requestId = raw && productId.test(raw) ? raw : undefined;
    let value: unknown;
    try {
      if (
        response.headers
          .get("content-type")
          ?.split(";")[0]
          .trim()
          .toLowerCase() !== "application/json"
      ) {
        await response.body?.cancel();
        throw new Error();
      }
      value = await response.json();
    } catch {
      throw new ReportApiError(
        signal.aborted ? "timeout" : "response",
        response.status,
        requestId,
      );
    }
    if (!response.ok) {
      const code =
        object(value) &&
        object(value.error) &&
        typeof value.error.code === "string" &&
        codes.has(value.error.code)
          ? value.error.code
          : "UNAVAILABLE";
      throw new ReportApiError("http", response.status, requestId, code);
    }
    if (response.status !== 200 || !valid(value))
      throw new ReportApiError("response", response.status, requestId);
    return value;
  }
  return {
    async load(query: DashboardQuery) {
      const [time, products] = await Promise.all([
        request<SalesReport>(`/reports/sales?${reportParams(query)}`, (v) =>
          validSalesReport(v, query),
        ),
        request<ProductReport>(
          `/reports/products?${reportParams(query, false)}`,
          (v) => validProductReport(v, query),
        ),
      ]);
      if (!matchingReports(time, products))
        throw new ReportApiError(
          "response",
          200,
          undefined,
          "INCONSISTENT_REPORT",
        );
      return { time, products };
    },
  };
}
