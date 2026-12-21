"""Alarm configuration, local-only drill and cleanup failure boundaries."""

from contextlib import ExitStack
from pathlib import Path
from unittest.mock import Mock, patch

import pytest
import verify_day24_operations as ops
import yaml

AWS = Path(__file__).resolve().parents[1] / "infra/aws"
STACK = yaml.safe_load((AWS / "template.yaml").read_text())["Resources"]
MONITOR = yaml.safe_load((AWS / "monitoring.yaml").read_text())
RESOURCES = MONITOR["Resources"]
ALARMS = {
    name: resource["Properties"]
    for name, resource in RESOURCES.items()
    if resource["Type"] == "AWS::CloudWatch::Alarm"
}


def test_monitoring_is_additive_and_requires_an_existing_destination():
    assert len(ALARMS) == 5
    assert set(RESOURCES) - set(ALARMS) == {"ApiFailureFilter"}
    assert set(MONITOR["Parameters"]) == {"ApplicationStack", "TopicName"}
    assert "Default" not in MONITOR["Parameters"]["TopicName"]
    assert MONITOR["Parameters"]["TopicName"]["AllowedPattern"] == (
        "[A-Za-z0-9_-]{1,256}"
    )
    assert "Outputs" not in MONITOR


@pytest.mark.parametrize("name", ALARMS)
def test_alarm_threshold_and_local_topic(name):
    alarm = ALARMS[name]
    assert alarm["Statistic"] == "Sum" and alarm["Period"] == 60
    assert alarm["Threshold"] == alarm["EvaluationPeriods"] == 1
    assert alarm["ComparisonOperator"] == "GreaterThanOrEqualToThreshold"
    assert alarm["TreatMissingData"] == "notBreaching"
    assert alarm.get("ActionsEnabled", True)
    assert (
        alarm["AlarmActions"]
        == alarm["OKActions"]
        == [
            {
                "Fn::Sub": (
                    "arn:${AWS::Partition}:sns:${AWS::Region}:"
                    "${AWS::AccountId}:${TopicName}"
                )
            }
        ]
    )


@pytest.mark.parametrize("tier", ["Api", "Web"])
@pytest.mark.parametrize("metric", ["Errors", "Throttles"])
def test_lambda_alarm_dimensions_follow_function_names(tier, metric):
    actual = STACK[tier + "Function"]["Properties"]["FunctionName"]["Fn::Sub"]
    alarm = ALARMS[tier + metric + "Alarm"]
    assert alarm["Namespace"] == "AWS/Lambda"
    assert alarm["MetricName"] == metric
    assert alarm["Dimensions"] == [
        {
            "Name": "FunctionName",
            "Value": {"Fn::Sub": actual.replace("AWS::StackName", "ApplicationStack")},
        }
    ]


def test_signal_filter_targets_only_api_and_no_high_cardinality_dimensions():
    metric = RESOURCES["ApiFailureFilter"]
    assert metric["Type"] == "AWS::Logs::MetricFilter"
    props = metric["Properties"]
    group = STACK["ApiLogs"]["Properties"]["LogGroupName"]["Fn::Sub"]
    assert props["LogGroupName"]["Fn::Sub"] == group.replace(
        "AWS::StackName", "ApplicationStack"
    )
    assert props["FilterPattern"] == '{ $.event = "sales_api_5xx" }'
    alarm = ALARMS["ApiHttp5xxAlarm"]
    assert "Dimensions" not in alarm
    assert alarm["Namespace"] == {"Fn::Sub": "SalesManager/${ApplicationStack}"}
    assert props["MetricTransformations"] == [
        {
            "MetricNamespace": alarm["Namespace"],
            "MetricName": alarm["MetricName"],
            "MetricValue": "1",
            "DefaultValue": 0,
        }
    ]


@pytest.mark.parametrize("tier", ["Api", "Web"])
def test_no_backup_or_notification_permissions_for_app(tier):
    role = STACK[tier + "Role"]["Properties"]
    assert not role.get("ManagedPolicyArns")
    for policy in role["Policies"]:
        for statement in policy["PolicyDocument"]["Statement"]:
            for action in statement["Action"]:
                assert "*" not in action
                assert action.split(":")[0] not in {"sns", "sqs", "cloudwatch"}
                assert "Backup" not in action and "Restore" not in action
    assert STACK[tier + "Logs"]["Properties"]["RetentionInDays"] == 7


def test_default_model_needs_no_network(monkeypatch):
    def forbidden(*args):
        pytest.fail("Unexpected client")

    monkeypatch.setattr(ops, "_client", forbidden)
    monkeypatch.setattr(ops, "dynamodb_client", forbidden)
    assert ops.verify() == {"modelled_transitions": ["ALARM", "OK"], "ministack": False}


def test_drill_ignores_external_settings(monkeypatch):
    monkeypatch.setenv("APP_ENV", "aws")
    monkeypatch.setenv("AWS_PROFILE", "not-configured")
    monkeypatch.setenv("AWS_ENDPOINT_URL", "https://example.invalid")
    monkeypatch.setenv("DYNAMODB_TABLE", "keep-me")
    with (
        patch.object(ops, "notify") as notify,
        patch.object(ops, "dynamodb_client") as db,
        patch.object(ops, "backup_and_restore", return_value={}) as backup,
    ):
        ops.verify(True)
    settings = db.call_args.args[0]
    assert settings is notify.call_args.args[0]
    assert settings.app_env == "test"
    assert settings.endpoint_url == "http://127.0.0.1:4566"
    assert settings.dynamodb_table.startswith("sales-manager-test-day24-")
    assert settings.dynamodb_table == backup.call_args.args[1]
    db.return_value.close.assert_called_once()


def test_existing_table_is_never_deleted():
    db = Mock()
    db.create_table.side_effect = RuntimeError("exists")
    with pytest.raises(RuntimeError, match="exists"), ExitStack() as cleanup:
        ops.backup_and_restore(db, "test", cleanup)
    db.delete_table.assert_not_called()
    db.delete_backup.assert_not_called()


def test_cleanup_owns_only_successful_creations():
    db = Mock()
    with (
        patch.object(ops, "seed_demo", side_effect=RuntimeError("failed")),
        pytest.raises(RuntimeError, match="failed"),
        ExitStack() as cleanup,
    ):
        ops.backup_and_restore(db, "test", cleanup)
    db.delete_table.assert_called_once_with(TableName="test")
    db.delete_backup.assert_not_called()


def test_missing_delivery_is_failure_with_cleanup():
    sns, sqs = Mock(), Mock()
    sns.create_topic.return_value = {"TopicArn": "local:test"}
    sns.subscribe.return_value = {"SubscriptionArn": "local:sub"}
    sqs.create_queue.return_value = {"QueueUrl": ops.LOCAL + "/test"}
    sqs.get_queue_attributes.return_value = {"Attributes": {"QueueArn": "queue:test"}}
    sqs.receive_message.return_value = {}
    with (
        patch.object(ops, "_client", side_effect=[sns, sqs]),
        pytest.raises(RuntimeError, match="missing notification"),
    ):
        ops.notify(None, "test", ["ALARM"])
    sns.unsubscribe.assert_called_once_with(SubscriptionArn="local:sub")
    sqs.delete_queue.assert_called_once_with(QueueUrl=ops.LOCAL + "/test")
    sns.delete_topic.assert_called_once_with(TopicArn="local:test")


def test_rejects_remote_queue_before_any_queue_operation():
    sns, sqs = Mock(), Mock()
    sns.create_topic.return_value = {"TopicArn": "local:test"}
    sqs.create_queue.return_value = {"QueueUrl": "https://example.invalid/test"}
    with (
        patch.object(ops, "_client", side_effect=[sns, sqs]),
        pytest.raises(RuntimeError, match="unexpected queue"),
    ):
        ops.notify(None, "test", ["ALARM"])
    sns.subscribe.assert_not_called()
    sqs.get_queue_attributes.assert_not_called()
    sqs.delete_queue.assert_not_called()
    sns.delete_topic.assert_called_once_with(TopicArn="local:test")


def test_report_success_does_not_hide_csv_mismatch():
    reader = Mock()
    reader.report.return_value = {"amount_yen": 880, "sale_count": 1}
    body = b"sale_id,sale_version,line_amount_yen\r\nx,2,550\r\nx,2,331\r\n"
    with (
        patch.object(ops, "ReportReader", return_value=reader),
        patch.object(ops, "generate_csv", return_value=Mock(body=body)),
        pytest.raises(RuntimeError, match="unexpected daily or CSV totals"),
    ):
        ops.check_totals(None, "x", 2)


def test_snapshot_includes_all_pages():
    client = Mock()
    first = {"PK": {"S": "a"}, "SK": {"S": "1"}}
    second = {"PK": {"S": "a"}, "SK": {"S": "2"}}
    paginator = client.get_paginator.return_value
    paginator.paginate.return_value = [{"Items": [first]}, {"Items": [second]}]
    assert ops.snapshot(client, "test") == {("a", "1"): first, ("a", "2"): second}
    paginator.paginate.assert_called_once_with(TableName="test", ConsistentRead=True)
