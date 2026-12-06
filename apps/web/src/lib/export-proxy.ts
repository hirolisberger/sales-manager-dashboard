import { ApiError } from "./api-client.ts";
import { createExportClient, ExportApiError } from "./export-client.ts";
import { validCriteria } from "./export-input.ts";
import { guardLocalWrite, readWriteBody, writeReply } from "./local-write.ts";
import { productId } from "./product-input.ts";

function failure(error: unknown) {
  if (!(error instanceof ApiError)) throw error;
  const rejected =
    error.kind === "http" &&
    [400, 404, 409, 410, 422].includes(error.status ?? 0);
  return writeReply(
    {
      code: error instanceof ExportApiError ? error.code : "UNAVAILABLE",
      requestId: error.requestId,
      uncertain: !rejected,
    },
    rejected ? (error.status as number) : 503,
  );
}
export async function exportWrite(
  request: Request,
  base: string | undefined,
  fetcher: typeof fetch = fetch,
) {
  const guard = guardLocalWrite(request, "POST");
  if (guard) return guard;
  const key = request.headers.get("idempotency-key");
  if (!key || !productId.test(key) || request.headers.has("if-match"))
    return writeReply({ code: "INVALID_REQUEST", uncertain: false }, 400);
  const parsed = await readWriteBody(request, 2048);
  if (!parsed.ok) return parsed.response;
  if (!validCriteria(parsed.value))
    return writeReply({ code: "VALIDATION_ERROR", uncertain: false }, 422);
  try {
    return writeReply(
      {
        ok: true,
        ...(await createExportClient(base, fetcher).create(parsed.value, key)),
      },
      200,
    );
  } catch (error) {
    return failure(error);
  }
}
export async function exportDownload(
  request: Request,
  id: string,
  base: string | undefined,
  fetcher: typeof fetch = fetch,
) {
  const url = new URL(request.url),
    host = request.headers.get("host");
  let origin: URL;
  try {
    origin = new URL(`http://${host}`);
  } catch {
    return writeReply({ code: "FORBIDDEN" }, 403);
  }
  if (
    url.protocol !== "http:" ||
    origin.host !== host ||
    !["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname) ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash ||
    (request.headers.has("origin") &&
      request.headers.get("origin") !== origin.origin) ||
    (request.headers.has("sec-fetch-site") &&
      request.headers.get("sec-fetch-site") !== "same-origin" &&
      request.headers.get("sec-fetch-site") !== "none")
  )
    return writeReply({ code: "FORBIDDEN" }, 403);
  if (request.method !== "GET" || url.search || !productId.test(id))
    return writeReply({ code: "INVALID_REQUEST" }, 400);
  try {
    const { job, bytes } = await createExportClient(base, fetcher).download(id);
    return new Response(bytes as BodyInit, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${job.filename}"`,
        "Content-Length": String(bytes.byteLength),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Export-SHA256": job.sha256,
      },
    });
  } catch (error) {
    return failure(error);
  }
}
