import assert from "node:assert/strict";
import test from "node:test";
import type {
  DynamoDBClient,
  PutItemCommandInput,
} from "@aws-sdk/client-dynamodb";
import type { InvokeCommandInput, LambdaClient } from "@aws-sdk/client-lambda";
import { apiOrigin } from "../src/lib/api-client.ts";
import {
  deployment,
  internalOrigin,
  invokeApi,
  sharedSessions,
} from "../src/lib/aws-runtime.ts";
import { trustedRequest } from "../src/lib/local-write.ts";

const arn = `arn:aws:lambda:ap-northeast-1:${"0".repeat(12)}:function:example-api`;
const endpoint = "https://example.execute-api.ap-northeast-1.amazonaws.com";
const example: NodeJS.ProcessEnv = {
  NODE_ENV: "test",
  APP_ENV: "aws",
  AWS_REGION: "ap-northeast-1",
  API_FUNCTION_ARN: arn,
  SESSION_TABLE: "example-Sessions-abc",
  AWS_LAMBDA_FUNCTION_NAME: "example-web",
  AWS_LAMBDA_RUNTIME_API: "runtime.invalid",
  AWS_ACCESS_KEY_ID: "test",
  AWS_SECRET_ACCESS_KEY: "test",
  AWS_SESSION_TOKEN: "test",
};
test("role credentials and same-stack destination required", () => {
  assert.equal(deployment(example).arn, arn);
  for (const override of [
    { APP_ENV: "test" },
    { AWS_PROFILE: "example" },
    { AWS_SESSION_TOKEN: "" },
    { API_BASE_URL: "http://127.0.0.1" },
    { AWS_ENDPOINT_URL_LAMBDA: "https://example.invalid" },
    { AWS_LAMBDA_RUNTIME_API: "" },
    { AWS_LAMBDA_FUNCTION_NAME: "other-web" },
    { SESSION_TABLE: "other-Sessions-x" },
    { API_FUNCTION_ARN: arn.replace("example-api", "other-api") },
  ])
    assert.throws(() => deployment({ ...example, ...override }));
});

test("HTTPS origin is exact, isolated from the local proxy path", () => {
  const previous = process.env;
  process.env = { ...previous, APP_ENV: "aws", PUBLIC_ORIGIN: endpoint };
  try {
    assert.equal(apiOrigin(undefined).origin, internalOrigin);
    assert.throws(() => apiOrigin("http://127.0.0.1:8000"));
    const req = (origin: string | null, host = new URL(endpoint).host) =>
      new Request("http://127.0.0.1:8080/api/auth/login", {
        headers: {
          host,
          ...(origin === null ? {} : { origin }),
          "x-forwarded-host": new URL(endpoint).host,
        },
      });
    assert.ok(trustedRequest(req(endpoint)));
    assert.ok(!trustedRequest(req(null)));
    assert.ok(trustedRequest(req(null), true));
    assert.ok(!trustedRequest(req(`${endpoint}.invalid`)));
    assert.ok(!trustedRequest(req(endpoint, "evil.invalid")));
    process.env.PUBLIC_ORIGIN = "https://disabled.invalid";
    assert.ok(
      !trustedRequest(req("https://disabled.invalid", "disabled.invalid")),
    );
  } finally {
    process.env = previous;
  }
});

test("session is shared, never keyed by the cookie, expires before TTL cleanup, and is deletable", async () => {
  let item: PutItemCommandInput["Item"];
  const db = {
    send: async (command: { input: PutItemCommandInput }) => {
      if (command.input.Item) {
        assert.ok(command.input.ConditionExpression);
        item = command.input.Item;
      } else if ("ConsistentRead" in command.input) {
        assert.equal(command.input.ConsistentRead, true);
        return { Item: item };
      } else item = undefined;
      return {};
    },
  } as unknown as DynamoDBClient;
  const a = sharedSessions(db, "sessions"),
    b = sharedSessions(db, "sessions");
  const data = {
    accessToken: "opaque",
    actorId: "example",
    storeId: "demo",
    expiresAt: Date.now() + 3600000,
  };
  const id = await a.create(data);
  assert.ok(item);
  assert.equal(item.session_hash.S?.length, 64);
  assert.ok(!JSON.stringify(item).includes(id));
  const session = await b.get(id);
  assert.equal(session?.accessToken, "opaque");
  assert.ok(session && session.expiresAt <= Date.now() + 900000);
  assert.equal(await b.get("bad"), undefined);
  item.expires_at = { N: String(Math.floor(Date.now() / 1000) - 1) };
  assert.equal(await b.get(id), undefined);
  await a.remove(id);
  assert.equal(item, undefined);
  await assert.rejects(a.create({ ...data, expiresAt: 0 }));
});

test("Invoke preserves query, body, ETag and CSV bytes, keeping cookies out", async () => {
  let calls = 0;
  const sdk = {
    send: async ({ input }: { input: InvokeCommandInput }) => {
      calls++;
      assert.equal(input.FunctionName, arn);
      assert.equal(input.InvocationType, "RequestResponse");
      const event = JSON.parse(
        Buffer.from(input.Payload as Uint8Array).toString(),
      );
      assert.equal(event.headers["if-match"], '"v1"');
      assert.equal(event.headers.cookie, undefined);
      assert.equal(event.headers["idempotency-key"], "example");
      assert.equal(event.rawQueryString, "limit=2");
      assert.equal(event.requestContext.http.method, "PATCH");
      assert.equal(Buffer.from(event.body, "base64").toString(), "紅茶");
      return {
        StatusCode: 200,
        Payload: Buffer.from(
          JSON.stringify({
            statusCode: 200,
            body: "77u/YQ==",
            headers: { etag: '"v2"' },
            isBase64Encoded: true,
          }),
        ),
      };
    },
  } as unknown as LambdaClient;
  const transport = invokeApi(sdk, arn);
  const reply = await transport(`${internalOrigin}/products?limit=2`, {
    method: "PATCH",
    body: "紅茶",
    headers: {
      "If-Match": '"v1"',
      Cookie: "dummy",
      "Idempotency-Key": "example",
    },
  });
  assert.equal(reply.headers.get("etag"), '"v2"');
  assert.deepEqual(
    [...new Uint8Array(await reply.arrayBuffer())],
    [239, 187, 191, 97],
  );
  await assert.rejects(transport("https://elsewhere.invalid/products"));
  await assert.rejects(transport(`${internalOrigin}/internal`));
  assert.equal(calls, 1);
});

test("failed Invoke cannot be mistaken for HTTP success", async () => {
  const client = {
    send: async () => ({
      FunctionError: "Unhandled",
      StatusCode: 200,
      Payload: Buffer.from("private"),
    }),
  } as unknown as LambdaClient;
  await assert.rejects(
    invokeApi(client, arn)(`${internalOrigin}/health`),
    /Internal invocation failed/,
  );
});
