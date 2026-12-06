import { ApiError, apiOrigin } from "./api-client.ts";
import {
  csvBytes,
  type ExportCriteria,
  validExportJob,
} from "./export-input.ts";
import { object, productId } from "./product-input.ts";
export class ExportApiError extends ApiError {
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
  "EXPORT_LIMIT_EXCEEDED",
  "REPORT_LIMIT_EXCEEDED",
  "REPORT_BUDGET_EXCEEDED",
  "QUERY_BUDGET_EXCEEDED",
  "REPORT_CHANGED",
  "IDEMPOTENCY_CONFLICT",
  "EXPORT_NOT_FOUND",
  "EXPORT_EXPIRED",
  "VALIDATION_ERROR",
  "PERIOD_TOO_LONG",
]);
export function createExportClient(
  base: string | undefined,
  fetcher: typeof fetch = fetch,
  timeoutMs = 25000,
) {
  const origin = apiOrigin(base, timeoutMs);
  async function request(path: string, body?: ExportCriteria, key?: string) {
    const signal = AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await fetcher(new URL(path, origin), {
        method: body ? "POST" : "GET",
        headers: {
          Accept: "application/json",
          ...(body
            ? {
                "Content-Type": "application/json",
                "Idempotency-Key": key as string,
              }
            : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        cache: "no-store",
        redirect: "error",
        signal,
      });
    } catch {
      throw new ExportApiError(signal.aborted ? "timeout" : "network");
    }
    const raw = response.headers.get("x-request-id");
    const id = raw && productId.test(raw) ? raw : undefined;
    if (!response.ok) {
      let code = "UNAVAILABLE";
      try {
        const v: unknown = await response.json();
        if (
          object(v) &&
          object(v.error) &&
          typeof v.error.code === "string" &&
          codes.has(v.error.code)
        )
          code = v.error.code;
      } catch {}
      throw new ExportApiError("http", response.status, id, code);
    }
    return { response, signal, id };
  }
  async function receipt(path: string, body?: ExportCriteria, key?: string) {
    const { response, signal, id } = await request(path, body, key);
    let value: unknown;
    try {
      if (
        response.headers
          .get("content-type")
          ?.split(";")[0]
          .trim()
          .toLowerCase() !== "application/json"
      )
        throw new Error();
      value = await response.json();
    } catch {
      throw new ExportApiError(
        signal.aborted ? "timeout" : "response",
        response.status,
        id,
      );
    }
    if (response.status !== (body ? 201 : 200) || !validExportJob(value, body))
      throw new ExportApiError("response", response.status, id);
    return { job: value, response, id };
  }
  return {
    async create(body: ExportCriteria, key: string) {
      const { job, response, id } = await receipt("/exports/sales", body, key);
      const replayed = response.headers.get("idempotency-replayed");
      if (!["true", "false"].includes(replayed ?? ""))
        throw new ExportApiError("response", 201, id);
      return { job, replayed: replayed === "true" };
    },
    async download(id: string) {
      if (!productId.test(id)) throw new ExportApiError("configuration");
      const { job } = await receipt(`/exports/${id}`);
      if (job.job_id !== id) throw new ExportApiError("response");
      const {
        response,
        signal,
        id: requestId,
      } = await request(`/exports/${id}/download`);
      try {
        return {
          job,
          bytes: await csvBytes(response, job.byte_size, job.sha256),
        };
      } catch {
        throw new ExportApiError(
          signal.aborted ? "timeout" : "response",
          response.status,
          requestId,
        );
      }
    },
  };
}
