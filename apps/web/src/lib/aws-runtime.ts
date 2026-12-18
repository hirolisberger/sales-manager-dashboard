import { createHash, randomBytes } from "node:crypto";
import {
  DeleteItemCommand,
  DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
} from "@aws-sdk/client-dynamodb";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import type { WebSession } from "./session-store.ts";

export const internalOrigin = "https://api.invalid";

// Lambda provides temporary role credentials. Do not fall back to a workstation profile.
export function deployment(env: NodeJS.ProcessEnv) {
  const arn = env.API_FUNCTION_ARN ?? "";
  const match =
    /^arn:aws:lambda:ap-northeast-1:[0-9]{12}:function:([a-z][a-z0-9-]{0,59})-api$/.exec(
      arn,
    );
  const table = env.SESSION_TABLE;
  const {
    AWS_ACCESS_KEY_ID: accessKeyId,
    AWS_SECRET_ACCESS_KEY: secretAccessKey,
    AWS_SESSION_TOKEN: sessionToken,
  } = env;
  if (
    env.APP_ENV !== "aws" ||
    env.AWS_REGION !== "ap-northeast-1" ||
    !match ||
    env.AWS_LAMBDA_FUNCTION_NAME !== `${match[1]}-web` ||
    !env.AWS_LAMBDA_RUNTIME_API ||
    !accessKeyId ||
    !secretAccessKey ||
    !sessionToken ||
    !table?.startsWith(`${match[1]}-Sessions-`) ||
    env.API_BASE_URL !== undefined ||
    env.AWS_PROFILE ||
    env.AWS_DEFAULT_PROFILE ||
    Object.keys(env).some((k) => k.startsWith("AWS_ENDPOINT_URL"))
  )
    throw new Error("Invalid AWS runtime");
  return {
    arn,
    table,
    options: {
      region: env.AWS_REGION,
      maxAttempts: 1,
      ignoreConfiguredEndpointUrls: true,
      credentials: { accessKeyId, secretAccessKey, sessionToken },
    },
  };
}

const key = (id: string) => ({
  session_hash: { S: createHash("sha256").update(id).digest("hex") },
});
const validId = (id?: string): id is string =>
  !!id && /^[A-Za-z0-9_-]{43}$/.test(id);

export function sharedSessions(
  db: Pick<DynamoDBClient, "send">,
  table: string,
) {
  return {
    async create(value: WebSession) {
      const id = randomBytes(32).toString("base64url");
      const now = Date.now();
      const expiry = Math.floor(Math.min(value.expiresAt, now + 900000) / 1000);
      if (
        !Number.isSafeInteger(expiry) ||
        expiry * 1000 <= now ||
        !value.accessToken ||
        value.accessToken.length > 16384 ||
        value.storeId !== "demo"
      )
        throw new Error("Session unavailable");
      await db.send(
        new PutItemCommand({
          TableName: table,
          ConditionExpression: "attribute_not_exists(session_hash)",
          Item: {
            ...key(id),
            expires_at: { N: String(expiry) },
            access_token: { S: value.accessToken },
            actor_id: { S: value.actorId },
            store_id: { S: value.storeId },
          },
        }),
      );
      return id;
    },
    async get(id?: string): Promise<WebSession | undefined> {
      if (!validId(id)) return;
      const { Item: item } = await db.send(
        new GetItemCommand({
          TableName: table,
          Key: key(id),
          ConsistentRead: true,
        }),
      );
      const expiresAt = Number(item?.expires_at?.N) * 1000;
      if (
        !item?.access_token?.S ||
        item.access_token.S.length > 16384 ||
        !item.actor_id?.S ||
        item.store_id?.S !== "demo" ||
        !Number.isSafeInteger(expiresAt) ||
        expiresAt <= Date.now() ||
        expiresAt > Date.now() + 900000
      )
        return;
      return {
        expiresAt,
        actorId: item.actor_id.S,
        storeId: item.store_id.S,
        accessToken: item.access_token.S,
      };
    },
    async remove(id?: string) {
      if (validId(id))
        await db.send(
          new DeleteItemCommand({ TableName: table, Key: key(id) }),
        );
    },
  };
}

export function invokeApi(
  client: Pick<LambdaClient, "send">,
  functionArn: string,
): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (
      url.origin !== internalOrigin ||
      !["GET", "POST", "PATCH", "PUT"].includes(request.method) ||
      !/^\/(health|auth\/login|products|sales|reports|exports|imports)(\/|$)/.test(
        url.pathname,
      )
    )
      throw new Error("Invalid internal destination");
    const headers: Record<string, string> = {};
    for (const name of [
      "authorization",
      "accept",
      "content-type",
      "if-match",
      "idempotency-key",
    ]) {
      const value = request.headers.get(name);
      if (value) headers[name] = value;
    }
    const event = {
      version: "2.0",
      rawPath: url.pathname,
      rawQueryString: url.search.slice(1),
      headers,
      requestContext: {
        http: {
          method: request.method,
          path: url.pathname,
          sourceIp: "127.0.0.1",
        },
      },
      isBase64Encoded: true,
      body: Buffer.from(await request.arrayBuffer()).toString("base64"),
    };
    const result = await client.send(
      new InvokeCommand({
        FunctionName: functionArn,
        InvocationType: "RequestResponse",
        Payload: Buffer.from(JSON.stringify(event)),
      }),
      { abortSignal: request.signal },
    );
    if (result.FunctionError || result.StatusCode !== 200 || !result.Payload)
      throw new Error("Internal invocation failed");
    const reply = JSON.parse(Buffer.from(result.Payload).toString("utf8"));
    if (
      !Number.isInteger(reply.statusCode) ||
      reply.statusCode < 200 ||
      reply.statusCode > 599 ||
      typeof reply.body !== "string" ||
      typeof reply.isBase64Encoded !== "boolean"
    )
      throw new Error("Invalid internal response");
    const body = reply.isBase64Encoded
      ? Buffer.from(reply.body, "base64")
      : reply.body;
    return new Response(reply.statusCode === 204 ? null : body, {
      status: reply.statusCode,
      headers: reply.headers,
    });
  };
}

let runtime: ReturnType<typeof createRuntime> | undefined;
function createRuntime() {
  const { options, arn, table } = deployment(process.env);
  return {
    sessions: sharedSessions(new DynamoDBClient(options), table),
    fetch: invokeApi(new LambdaClient(options), arn),
  };
}
export function awsRuntime() {
  runtime ??= createRuntime();
  return runtime;
}
