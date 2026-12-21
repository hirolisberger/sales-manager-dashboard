// Temporary local table only. Do not inherit a real endpoint, profile or credentials.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { sharedSessions } from "../apps/web/src/lib/aws-runtime.ts";

const requireWeb = createRequire(new URL("../apps/web/package.json", import.meta.url));
const { DynamoDBClient, CreateTableCommand, DeleteTableCommand, waitUntilTableExists } =
  requireWeb("@aws-sdk/client-dynamodb");
const config = {
  region: "ap-northeast-1",
  endpoint: "http://127.0.0.1:4566",
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
  maxAttempts: 1,
  ignoreConfiguredEndpointUrls: true,
};
const first = new DynamoDBClient(config);
const second = new DynamoDBClient(config);
const TableName = `sales-manager-test-day23-${randomUUID()}`;
let created = false;
try {
  await first.send(new CreateTableCommand({
    TableName,
    AttributeDefinitions: [{ AttributeName: "session_hash", AttributeType: "S" }],
    KeySchema: [{ AttributeName: "session_hash", KeyType: "HASH" }],
    BillingMode: "PAY_PER_REQUEST",
  }));
  created = true;
  await waitUntilTableExists(
    { client: first, minDelay: 1, maxDelay: 2, maxWaitTime: 20 },
    { TableName },
  );
  const writer = sharedSessions(first, TableName);
  const reader = sharedSessions(second, TableName);
  const id = await writer.create({
    accessToken: "test", actorId: "example", storeId: "demo",
    expiresAt: Date.now() + 3600000,
  });
  const value = await reader.get(id);
  assert.ok(value && value.storeId === "demo" && value.expiresAt <= Date.now() + 900000);
  await reader.remove(id);
  assert.equal(await writer.get(id), undefined);
} finally {
  try {
    if (created) await first.send(new DeleteTableCommand({ TableName }));
  } finally {
    first.destroy();
    second.destroy();
  }
}
