"""Offline checks: no AWS account, connection or real credentials."""

import json
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock, patch

import pytest
from sales_manager_api import lambda_handler as entry
from sales_manager_api.app import create_app
from sales_manager_api.aws import signing_secret
from sales_manager_api.settings import Settings

REGION = "ap-northeast-1"
ACCOUNT = "0" * 12
FUNCTION = f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:example-api"
SECRET = f"arn:aws:secretsmanager:{REGION}:{ACCOUNT}:secret:example"
EVENT = {
    "version": "2.0",
    "requestContext": {
        "http": {"path": "/health", "sourceIp": "127.0.0.1", "method": "GET"}
    },
}


@pytest.fixture
def runtime():
    env = {
        "AWS_LAMBDA_FUNCTION_NAME": "example-api",
        "AWS_LAMBDA_RUNTIME_API": "runtime.invalid",
        "AWS_ACCESS_KEY_ID": "test",
        "AWS_SECRET_ACCESS_KEY": "test",
        "AWS_SESSION_TOKEN": "test",
        "CURSOR_SECRET_ARN": SECRET,
        "AWS_REGION": REGION,
        "APP_ENV": "aws",
        "COGNITO_POOL_ID": "ap-northeast-1_demo",
        "COGNITO_CLIENT_ID": "example",
        "DYNAMODB_TABLE": "example-Sales-abc",
        "S3_EXPORT_BUCKET": "example-exports-demo",
    }
    entry.adapter.cache_clear()
    with patch.dict("os.environ", env, clear=True):
        yield env
    entry.adapter.cache_clear()


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("AWS_PROFILE", "dev"),
        ("AWS_ENDPOINT_URL_DYNAMODB", "http://localhost"),
        ("AWS_SESSION_TOKEN", ""),
        ("AWS_LAMBDA_RUNTIME_API", ""),
        ("AWS_LAMBDA_FUNCTION_NAME", "other-api"),
        ("DYNAMODB_TABLE", "another-Sales-abc"),
        ("S3_EXPORT_BUCKET", "sales-manager-test-bucket"),
        ("COGNITO_CLIENT_ID", ""),
        ("COGNITO_POOL_ID", "other_pool"),
        ("STORE_ID", "other"),
        ("CURSOR_SECRET_ARN", SECRET.replace(ACCOUNT, "1" * 12)),
        ("APP_ENV", "test"),
    ],
)
def test_invalid_deployment_rejected_before_secrets(runtime, name, value, monkeypatch):
    monkeypatch.setenv(name, value)
    with patch.object(entry, "signing_secret") as sdk:
        assert (
            entry.handler(EVENT, SimpleNamespace(invoked_function_arn=FUNCTION))[
                "statusCode"
            ]
            == 503
        )
        sdk.assert_not_called()


def test_secret_access_and_cold_start(runtime):
    with patch.object(entry, "signing_secret", return_value="A" * 64) as lookup:
        for _ in range(2):
            result = entry.handler(
                EVENT, SimpleNamespace(invoked_function_arn=FUNCTION)
            )
            assert result["statusCode"] == 200
            assert result["headers"]["x-request-id"]
        assert lookup.call_count == 1 and lookup.call_args.args[1] == SECRET
        original = entry.adapter(FUNCTION).app.state
        entry.adapter.cache_clear()
        other = entry.adapter(FUNCTION).app.state
        first = [
            original.product_cursor_key,
            original.sale_cursor_key,
            original.revision_cursor_key,
        ]
        assert len(set(first)) == 3
        assert first == [
            other.product_cursor_key,
            other.sale_cursor_key,
            other.revision_cursor_key,
        ]


def test_no_credentials_or_sdk_errors_in_response(runtime, caplog):
    with patch.object(
        entry, "signing_secret", side_effect=RuntimeError("sensitive detail")
    ):
        result = entry.handler(EVENT, SimpleNamespace(invoked_function_arn=FUNCTION))
        assert result["statusCode"] == 503
        assert "sensitive detail" not in json.dumps(result) + caplog.text
    with patch.object(entry, "signing_secret", return_value="short"):
        assert (
            entry.handler(EVENT, SimpleNamespace(invoked_function_arn=FUNCTION))[
                "statusCode"
            ]
            == 503
        )


def test_aws_jwks_uses_configured_issuer(runtime):
    auth = create_app(Settings(), signing_key=b"x" * 64).state.auth
    opener = MagicMock()
    res = opener.open.return_value.__enter__.return_value
    res.headers.get_content_type.return_value = "application/json"
    res.read.return_value = b'{"keys":[]}'
    with patch("sales_manager_api.auth.build_opener", return_value=opener):
        assert auth._keys() == {"keys": []}
    opener.open.assert_called_once_with(
        "https://cognito-idp.ap-northeast-1.amazonaws.com/ap-northeast-1_demo/.well-known/jwks.json",
        timeout=3,
    )


def test_secret_client_closed_and_local_refused(runtime):
    fake = Mock()
    fake.get_secret_value.return_value = {"SecretString": "test"}
    with patch("sales_manager_api.aws._client", return_value=fake) as sdk:
        with pytest.raises(ValueError):
            signing_secret(
                Settings(APP_ENV="test", S3_EXPORT_BUCKET="sales-manager-test-bucket"),
                SECRET,
            )
        sdk.assert_not_called()
        assert signing_secret(Settings(), SECRET) == "test"
        fake.get_secret_value.assert_called_once_with(SecretId=SECRET)
        fake.close.assert_called_once()
