export const writeReply = (body: unknown, status: number) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** On Lambda only the configured HTTPS origin is trusted, never a forwarded header. */
export function trustedRequest(request: Request, download = false): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && !(download && site === "none"))
    return false;
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (process.env.APP_ENV === "aws") {
    const expected = process.env.PUBLIC_ORIGIN;
    return (
      !!expected &&
      /^https:\/\/[a-z0-9]+\.execute-api\.ap-northeast-1\.amazonaws\.com$/.test(
        expected,
      ) &&
      expected === `https://${host}` &&
      ((download && origin === null) || origin === expected)
    );
  }
  try {
    const url = new URL(`http://${host}`);
    return (
      new URL(request.url).protocol === "http:" &&
      url.host === host &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) &&
      ((download && origin === null) || origin === url.origin)
    );
  } catch {
    return false;
  }
}

export function guardLocalWrite(
  request: Request,
  method: string,
): Response | null {
  const url = new URL(request.url);
  if (!trustedRequest(request))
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
