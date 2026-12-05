export const writeReply = (body: unknown, status: number) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** Next's worker URL may have a different port; compare public Host and Origin. */
export function guardLocalWrite(
  request: Request,
  method: string,
): Response | null {
  const url = new URL(request.url);
  const host = request.headers.get("host");
  let publicUrl: URL;
  try {
    publicUrl = new URL(`http://${host}`);
  } catch {
    return writeReply({ code: "FORBIDDEN", uncertain: false }, 403);
  }
  if (
    url.protocol !== "http:" ||
    !host ||
    publicUrl.host !== host ||
    publicUrl.pathname !== "/" ||
    publicUrl.username ||
    publicUrl.password ||
    publicUrl.search ||
    publicUrl.hash ||
    !["127.0.0.1", "localhost", "[::1]"].includes(publicUrl.hostname) ||
    request.headers.get("origin") !== publicUrl.origin ||
    (request.headers.has("sec-fetch-site") &&
      request.headers.get("sec-fetch-site") !== "same-origin")
  )
    return writeReply({ code: "FORBIDDEN", uncertain: false }, 403);
  if (request.method !== method || url.search)
    return writeReply({ code: "INVALID_REQUEST", uncertain: false }, 400);
  if (
    request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
    "application/json"
  )
    return writeReply({ code: "INVALID_REQUEST", uncertain: false }, 415);
  return null;
}

export async function readWriteBody(
  request: Request,
  limit: number,
): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  try {
    const reader = request.body?.getReader();
    if (!reader) throw new Error();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        return {
          ok: false,
          response: writeReply(
            { code: "INVALID_REQUEST", uncertain: false },
            413,
          ),
        };
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return {
      ok: true,
      value: JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      ),
    };
  } catch {
    return {
      ok: false,
      response: writeReply({ code: "INVALID_REQUEST", uncertain: false }, 400),
    };
  }
}
