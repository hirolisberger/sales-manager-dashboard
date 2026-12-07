import { ApiError, apiOrigin } from "./api-client.ts";
import {
  validImportBody,
  validImportResult,
  validPreview,
} from "./import-input.ts";
import { object, productId } from "./product-input.ts";
export class ImportApiError extends ApiError {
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
export const importCodes = new Set([
  "CSV_INVALID",
  "PREVIEW_CHANGED",
  "IDEMPOTENCY_CONFLICT",
  "VALIDATION_ERROR",
  "IMPORT_TOO_LARGE",
  "INVALID_ENCODING",
]);
export function createImportClient(
  base: string | undefined,
  fetcher: typeof fetch = fetch,
  timeoutMs = 25000,
) {
  const origin = apiOrigin(base, timeoutMs);
  return async (
    body: { csv_text: string; preview_hash?: string },
    key?: string,
  ) => {
    const commit = key !== undefined;
    if (!validImportBody(body, commit) || (commit && !productId.test(key)))
      throw new ImportApiError("configuration");
    const signal = AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await fetcher(
        new URL(commit ? "/imports/sales" : "/imports/sales/preview", origin),
        {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            ...(key ? { "Idempotency-Key": key } : {}),
          },
          body: JSON.stringify(body),
          cache: "no-store",
          redirect: "error",
          signal,
        },
      );
    } catch {
      throw new ImportApiError(signal.aborted ? "timeout" : "network");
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
      )
        throw new Error();
      value = await response.json();
    } catch {
      throw new ImportApiError(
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
        importCodes.has(value.error.code)
          ? value.error.code
          : "UNAVAILABLE";
      throw new ImportApiError("http", response.status, requestId, code);
    }
    if (
      response.status !== (commit ? 201 : 200) ||
      !(commit ? validImportResult(value) : validPreview(value))
    )
      throw new ImportApiError("response", response.status, requestId);
    const replayed = response.headers.get("idempotency-replayed");
    if (commit && !["true", "false"].includes(replayed ?? ""))
      throw new ImportApiError("response", response.status, requestId);
    return { value, replayed: replayed === "true" };
  };
}
