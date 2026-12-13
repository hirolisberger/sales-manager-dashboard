import { ApiError } from "./api-client.ts";
import { createImportClient, ImportApiError } from "./import-client.ts";
import { validImportBody } from "./import-input.ts";
import { guardLocalWrite, readWriteBody, writeReply } from "./local-write.ts";
import { productId } from "./product-input.ts";
export async function importWrite(
  request: Request,
  base: string | undefined,
  commit: boolean,
  fetcher: typeof fetch = fetch,
) {
  const guard = guardLocalWrite(request, "POST");
  if (guard) return guard;
  const key = request.headers.get("idempotency-key");
  if (
    request.headers.has("if-match") ||
    (commit ? !key || !productId.test(key) : key !== null)
  )
    return writeReply({ code: "INVALID_REQUEST", uncertain: false }, 400);
  const parsed = await readWriteBody(request, 400 * 1024);
  if (!parsed.ok) return parsed.response;
  if (!validImportBody(parsed.value, commit))
    return writeReply({ code: "VALIDATION_ERROR", uncertain: false }, 422);
  try {
    return writeReply(
      {
        ok: true,
        ...(await createImportClient(base, fetcher)(
          parsed.value,
          commit ? (key as string) : undefined,
        )),
      },
      200,
    );
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    const rejected =
      error.kind === "http" &&
      [400, 403, 409, 413, 415, 422].includes(error.status ?? 0);
    return writeReply(
      {
        code: error instanceof ImportApiError ? error.code : "UNAVAILABLE",
        requestId: error.requestId,
        uncertain: commit && !rejected,
      },
      rejected ? (error.status as number) : 503,
    );
  }
}
