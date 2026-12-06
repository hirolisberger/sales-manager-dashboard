import sys
from unittest.mock import Mock, patch

import pytest
from botocore.exceptions import ClientError, EndpointConnectionError
from sales_manager_api.export_bootstrap import main
from sales_manager_api.settings import Settings


@pytest.mark.parametrize(
    "name",
    [
        "my-production-bucket",
        "Sales-Manager-local-exports",
        "sales-manager-local-x",
        "sales-manager-local-private.bucket",
        "sales-manager-test-bad_name",
        "sales-manager-test-" + "x" * 50,
        "sales-manager-local--bad",
        "sales-manager-local-exports/other",
    ],
)
def test_bucket_names_are_explicit_local_namespace(name):
    with pytest.raises(ValueError):
        Settings(S3_EXPORT_BUCKET=name)


@pytest.mark.parametrize("region", ["ap-northeast-1", "us-east-1"])
def test_bootstrap_creates_only_missing_local_bucket(monkeypatch, region):
    monkeypatch.setattr(sys, "argv", ["export-bootstrap"])
    client = Mock()
    client.head_bucket.side_effect = ClientError(
        {"Error": {"Code": "404"}}, "HeadBucket"
    )
    with (
        patch(
            "sales_manager_api.export_bootstrap.load_settings",
            return_value=Settings(APP_ENV="test", AWS_REGION=region),
        ),
        patch("sales_manager_api.export_bootstrap.s3_client", return_value=client),
    ):
        main()
    args = client.create_bucket.call_args.kwargs
    assert args["Bucket"] == "sales-manager-local-exports"
    assert ("CreateBucketConfiguration" in args) == (region != "us-east-1")
    assert "ACL" not in args
    client.close.assert_called_once()


def test_bootstrap_existing_data_retained(monkeypatch):
    monkeypatch.setattr(sys, "argv", ["export-bootstrap"])
    client = Mock()
    with patch("sales_manager_api.export_bootstrap.s3_client", return_value=client):
        main()
    client.create_bucket.assert_not_called()
    client.delete_bucket.assert_not_called()
    client.close.assert_called_once()


@pytest.mark.parametrize(
    "error",
    [
        ClientError({"Error": {"Code": "403", "Message": "PRIVATE"}}, "HeadBucket"),
        EndpointConnectionError(endpoint_url="PRIVATE"),
    ],
)
def test_bootstrap_safe_failure_and_no_unexpected_creation(monkeypatch, capsys, error):
    monkeypatch.setattr(sys, "argv", ["export-bootstrap"])
    client = Mock()
    client.head_bucket.side_effect = error
    with (
        patch("sales_manager_api.export_bootstrap.s3_client", return_value=client),
        pytest.raises(SystemExit) as e,
    ):
        main()
    assert e.value.code == 1 and "PRIVATE" not in capsys.readouterr().err
    client.create_bucket.assert_not_called()
    client.close.assert_called_once()


def test_bootstrap_aws_rejected_before_sdk(monkeypatch):
    monkeypatch.setattr(sys, "argv", ["export-bootstrap"])
    with (
        patch(
            "sales_manager_api.export_bootstrap.load_settings",
            return_value=Settings(APP_ENV="aws", AWS_REGION="ap-northeast-1"),
        ),
        patch(
            "sales_manager_api.export_bootstrap.s3_client",
            side_effect=AssertionError("No SDK"),
        ),
        pytest.raises(SystemExit) as e,
    ):
        main()
    assert e.value.code == 1
