"""Day 24. Local alarm model, optional loopback SNS/SQS and backup drill."""

import argparse
import csv
import json
import sys
import time
from contextlib import ExitStack, closing, redirect_stdout
from io import StringIO
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import urlsplit
from uuid import UUID, uuid4

from sales_manager_api import lambda_handler
from sales_manager_api.aws import _client, dynamodb_client
from sales_manager_api.bootstrap import ATTRIBUTES, KEY_SCHEMA, seed_demo
from sales_manager_api.csv_exports import generate_csv
from sales_manager_api.reports import ReportQuery, ReportReader
from sales_manager_api.repository import DynamoRepository
from sales_manager_api.sale_models import Cancellation, SaleCreate, SalePatch
from sales_manager_api.sales import SaleService
from sales_manager_api.settings import Settings

LOCAL = "http://127.0.0.1:4566"
DAY = "2026-01-01"
ACTOR = "demo-admin"


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def model_notifications():
    """One synthetic request per period. No CloudWatch calls or real log data."""
    event = {
        "version": "2.0",
        "requestContext": {"http": {}},
        "headers": {"authorization": "private-marker"},
        "body": "private-marker",
    }
    context = SimpleNamespace(invoked_function_arn="offline")
    notifications = []
    previous = "OK"
    for status in (200, 401, 503, 503, 200):
        with (
            patch.object(lambda_handler, "adapter") as factory,
            redirect_stdout(StringIO()) as output,
        ):
            if status == 503:
                factory.side_effect = RuntimeError("private-marker")
            else:
                factory.return_value.return_value = {"statusCode": status}
            response = lambda_handler.handler(event, context)
        require(response["statusCode"] == status, "unexpected response")
        line = output.getvalue()
        if status == 503:
            request_id = response["headers"]["x-request-id"]
            require(UUID(request_id).version == 4, "invalid request ID")
            require(
                json.loads(line)
                == {"event": "sales_api_5xx", "request_id": request_id, "status": 503},
                "unsafe signal",
            )
        else:
            require(not line, "unexpected signal")
        state = "ALARM" if line else "OK"
        if state != previous:
            notifications.append(state)
        previous = state
    require(notifications == ["ALARM", "OK"], "wrong transitions")
    return notifications


def notify(settings, name, notifications):
    """Send modelled states to a disposable local queue, never to a person."""
    with ExitStack() as cleanup:
        sns = cleanup.enter_context(closing(_client(settings, "sns")))
        sqs = cleanup.enter_context(closing(_client(settings, "sqs")))
        topic = sns.create_topic(Name=name)["TopicArn"]
        require(topic.endswith(":" + name), "unexpected topic")
        cleanup.callback(sns.delete_topic, TopicArn=topic)
        queue = sqs.create_queue(QueueName=name)["QueueUrl"]
        require(
            urlsplit(queue).netloc == urlsplit(LOCAL).netloc
            and queue.startswith(LOCAL + "/")
            and queue.endswith("/" + name),
            "unexpected queue",
        )
        cleanup.callback(sqs.delete_queue, QueueUrl=queue)
        arn = sqs.get_queue_attributes(QueueUrl=queue, AttributeNames=["QueueArn"])[
            "Attributes"
        ]["QueueArn"]
        require(arn.endswith(":" + name), "unexpected queue ARN")
        subscription = sns.subscribe(TopicArn=topic, Protocol="sqs", Endpoint=arn)[
            "SubscriptionArn"
        ]
        cleanup.callback(sns.unsubscribe, SubscriptionArn=subscription)
        for state in notifications:
            sns.publish(TopicArn=topic, Message=state)
            for _ in range(5):
                messages = sqs.receive_message(QueueUrl=queue, WaitTimeSeconds=1).get(
                    "Messages", []
                )
                if messages:
                    break
            require(messages, "missing notification")
            message = messages[0]
            envelope = json.loads(message["Body"])
            require(
                envelope["TopicArn"] == topic and envelope["Message"] == state,
                "wrong notification",
            )
            sqs.delete_message(QueueUrl=queue, ReceiptHandle=message["ReceiptHandle"])


def snapshot(client, table):
    # Only small, disposable fixtures, with writes stopped.
    return {
        (item["PK"]["S"], item["SK"]["S"]): item
        for page in client.get_paginator("scan").paginate(
            TableName=table, ConsistentRead=True
        )
        for item in page["Items"]
    }


def check_totals(repo, sale_id, version):
    period = {"start_date": DAY, "end_date": DAY}
    reader = ReportReader(repo)
    daily = reader.report(
        ReportQuery.parse({**period, "group_by": "day"}, temporal=True), temporal=True
    )
    export = generate_csv(reader, ReportQuery.parse(period, temporal=False))
    rows = list(csv.DictReader(StringIO(export.body.decode("utf-8-sig"), newline="")))
    expected_yen = 880 if version == 2 else 0
    require(
        daily["amount_yen"]
        == sum(int(r["line_amount_yen"]) for r in rows)
        == expected_yen
        and daily["sale_count"] == (1 if version == 2 else 0)
        and len(rows) == (2 if version == 2 else 0)
        and all(
            r["sale_id"] == sale_id and int(r["sale_version"]) == version for r in rows
        ),
        "unexpected daily or CSV totals",
    )
    return daily["amount_yen"], len(rows)


def backup_and_restore(client, source, cleanup):
    target = source + "-restored"
    client.create_table(
        TableName=source,
        AttributeDefinitions=ATTRIBUTES,
        KeySchema=KEY_SCHEMA,
        BillingMode="PAY_PER_REQUEST",
    )
    cleanup.callback(client.delete_table, TableName=source)
    waiter = client.get_waiter("table_exists")
    wait = {"Delay": 1, "MaxAttempts": 15}
    waiter.wait(TableName=source, WaiterConfig=wait)
    repo = DynamoRepository(client, source, "demo")
    seed_demo(repo)
    service = SaleService(repo, actor=ACTOR)
    original = SaleCreate(
        sale_date=DAY,
        lines=[
            {
                "product_id": f"00000000-0000-4000-8000-{suffix:012d}",
                "unit_price_yen": price,
                "quantity": quantity,
            }
            for suffix, price, quantity in [(1, 550, 2), (2, 330, 1)]
        ],
    )
    key = str(uuid4())
    first = service.create(original, key).body
    sale_id = first["id"]
    sale_key = "SALE#" + sale_id
    change = SalePatch(
        sale_date=DAY,
        reason="数量訂正",
        lines=[
            {
                "line_id": line["line_id"],
                "product_id": line["product_id"],
                "unit_price_yen": line["unit_price_yen"],
                "quantity": 1,
            }
            for line in first["lines"]
        ],
    )
    corrected = service.patch(sale_id, change, str(uuid4()), '"v1"').body
    require(
        first["total_amount_yen"] == 1430
        and corrected["total_amount_yen"] == 880
        and corrected["version"] == 2
        and corrected["status"] == "confirmed",
        "wrong sale fixture",
    )
    expected = snapshot(client, source)
    details = client.create_backup(TableName=source, BackupName=source)["BackupDetails"]
    arn = details["BackupArn"]
    require(
        details["BackupName"] == source and f":table/{source}/backup/" in arn,
        "unexpected backup",
    )
    cleanup.callback(client.delete_backup, BackupArn=arn)
    for _ in range(15):
        description = client.describe_backup(BackupArn=arn)["BackupDescription"]
        if description["BackupDetails"]["BackupStatus"] == "AVAILABLE":
            break
        time.sleep(1)
    else:
        raise TimeoutError("backup not ready")
    cancelled = service.cancel(
        sale_id, Cancellation(reason="取消の試験"), str(uuid4()), '"v2"'
    ).body
    require(
        cancelled["version"] == 3 and cancelled["status"] == "cancelled",
        "source was not changed",
    )
    check_totals(repo, sale_id, 3)
    after = snapshot(client, source)
    client.restore_table_from_backup(BackupArn=arn, TargetTableName=target)
    cleanup.callback(client.delete_table, TableName=target)
    waiter.wait(TableName=target, WaiterConfig=wait)
    restored = DynamoRepository(client, target, "demo")
    for pk, sk in [(sale_key, "CURRENT"), ("DAY#" + DAY, sale_key)]:
        item_key = restored.key(pk, sk)
        require(restored.get(item_key) == {**item_key, **corrected}, "wrong sale")
    for version, operation in [(1, "created"), (2, "corrected")]:
        revision = restored.get(restored.key(sale_key, f"REV#{version:010d}"))
        require(
            revision["actor_id"] == ACTOR
            and revision["operation"] == operation
            and revision["after"] == (first if version == 1 else corrected),
            "wrong revision",
        )
    require(
        revision["before"] == first and revision["reason"] == change.reason,
        "wrong correction",
    )
    other = DynamoRepository(client, target, "other")
    require(other.get(other.key(sale_key, "CURRENT")) is None, "other store saw sale")
    try:
        other.get(restored.key(sale_key, "CURRENT"))
    except ValueError:
        pass
    else:
        raise RuntimeError("cross-store key was accepted")
    require(snapshot(client, target) == expected, "restored data mismatch")
    amount, count = check_totals(restored, sale_id, 2)
    replay = SaleService(restored, actor=ACTOR).create(original, key)
    require(replay.replayed and replay.body == first, "lost idempotency record")
    require(snapshot(client, target) == expected, "replay changed restored data")
    require(snapshot(client, source) == after, "source changed during restore")
    return {
        "restored_yen": amount,
        "restored_csv_rows": count,
        "restored_version": 2,
        "source_version": 3,
        "restored_items": len(expected),
        "replay_without_write": True,
    }


def verify(ministack=False):
    states = model_notifications()
    result = {"modelled_transitions": states, "ministack": ministack}
    if ministack:
        name = "sales-manager-test-day24-" + uuid4().hex
        settings = Settings(
            APP_ENV="test",
            AWS_REGION="ap-northeast-1",
            AWS_ENDPOINT_URL=LOCAL,
            DYNAMODB_TABLE=name,
            STORE_ID="demo",
            S3_EXPORT_BUCKET="sales-manager-test-day24",
            LOG_LEVEL="WARNING",
            COGNITO_POOL_ID="",
            COGNITO_CLIENT_ID="",
        )
        notify(settings, name, states)
        result["queue_received"] = states
        with ExitStack() as cleanup:
            client = cleanup.enter_context(closing(dynamodb_client(settings)))
            result.update(backup_and_restore(client, name, cleanup))
        result["cleanup_completed"] = True
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--ministack", action="store_true")
    try:
        print(json.dumps(verify(parser.parse_args().ministack), indent=2))
    except Exception as error:
        print(f"Day 24 verification failed ({type(error).__name__})", file=sys.stderr)
        sys.exit(1)
