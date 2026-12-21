"""Offline checks: no AWS account, connection or real credentials."""

import base64
import csv
import json
import time
from io import BytesIO, StringIO
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock, patch
from uuid import UUID, uuid4

import jwt
import pytest
from botocore.exceptions import ClientError
from cryptography.hazmat.primitives.asymmetric import rsa
from sales_manager_api import lambda_handler as entry
from sales_manager_api.app import create_app
from sales_manager_api.aws import signing_secret
from sales_manager_api.csv_exports import COLUMNS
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


@pytest.fixture
def gateway(runtime, monkeypatch):
    """Exercise the AWS entry point and real authorization with offline services."""
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(key.public_key()))
    public.update(kid="unit", use="sig", alg="RS256")
    db, s3 = Mock(), Mock()
    db.get_item.return_value = {}
    db.query.return_value = {"Items": []}
    monkeypatch.setattr(entry, "signing_secret", lambda *_: "A" * 64)
    monkeypatch.setattr(
        "sales_manager_api.aws._client",
        lambda settings, name: {"dynamodb": db, "s3": s3}[name],
    )
    auth = entry.adapter(FUNCTION).app.state.auth
    auth.fetch_keys = lambda: {"keys": [public]}
    actor = str(uuid4())

    def invoke(path, body=None, group="sales-demo-admins"):
        method = "GET" if body is None else "POST"
        headers = {"content-type": "application/json", "idempotency-key": str(uuid4())}
        if group is not None:
            now = int(time.time())
            token = jwt.encode(
                {
                    "iss": auth.issuer,
                    "sub": actor,
                    "token_use": "access",
                    "client_id": runtime["COGNITO_CLIENT_ID"],
                    "cognito:groups": [group],
                    "iat": now,
                    "exp": now + 900,
                },
                key,
                algorithm="RS256",
                headers={"kid": "unit"},
            )
            headers["authorization"] = "Bearer " + token
        event = {
            "version": "2.0",
            "requestContext": {
                "http": {"path": path, "sourceIp": "127.0.0.1", "method": method}
            },
            "headers": headers,
            "isBase64Encoded": True,
            "body": base64.b64encode(json.dumps(body).encode()).decode()
            if body
            else "",
        }
        return entry.handler(event, SimpleNamespace(invoked_function_arn=FUNCTION))

    return invoke, db, s3


def test_deployed_product_registration(gateway, runtime):
    invoke, db, _ = gateway
    product = {"code": "TEA", "name": "紅茶", "default_unit_price_yen": 330}
    result = invoke("/products", product)
    assert result["statusCode"] == 201
    assert json.loads(result["body"])["code"] == product["code"]
    writes = db.transact_write_items.call_args.kwargs["TransactItems"]
    assert len(writes) == 3
    for action in writes:
        assert action["Put"]["TableName"] == runtime["DYNAMODB_TABLE"]
        assert action["Put"]["Item"]["PK"]["S"].startswith("STORE#demo#")


def test_deployed_empty_csv(gateway, runtime):
    invoke, db, s3 = gateway
    period = {"start_date": "2026-01-01", "end_date": "2026-01-01"}
    result = invoke("/exports/sales", period)
    assert result["statusCode"] == 201
    job = json.loads(result["body"])
    assert job["row_count"] == job["sale_count"] == 0
    assert db.query.call_args.kwargs["TableName"] == runtime["DYNAMODB_TABLE"]
    db.transact_write_items.assert_called_once()
    s3.put_object.assert_called_once()
    saved = s3.put_object.call_args.kwargs
    assert saved["Bucket"] == runtime["S3_EXPORT_BUCKET"]
    assert saved["Key"].startswith("exports/demo/")
    rows = csv.reader(StringIO(saved["Body"].decode("utf-8-sig"), newline=""))
    assert list(rows) == [list(COLUMNS)]

    job_item = db.transact_write_items.call_args.kwargs["TransactItems"][0]["Put"][
        "Item"
    ]
    db.get_item.return_value = {"Item": job_item}
    s3.get_object.return_value = {
        "Body": BytesIO(saved["Body"]),
        "ContentLength": len(saved["Body"]),
        "ContentType": saved["ContentType"],
    }
    download = invoke(job["download_url"])
    assert download["statusCode"] == 200 and download["isBase64Encoded"]
    assert base64.b64decode(download["body"]) == saved["Body"]


@pytest.mark.parametrize(
    ("group", "status"), [(None, 401), ("sales-other-admins", 403)]
)
def test_deployed_storage_requires_store_admin(gateway, group, status):
    invoke, db, s3 = gateway
    for path in ("/products", "/sales"):
        assert invoke(path, group=group)["statusCode"] == status
    assert not db.mock_calls and not s3.mock_calls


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


def test_storage_failure_correlates_one_signal_and_recovers(gateway, capsys, caplog):
    invoke, db, _ = gateway
    db.query.side_effect = ClientError(
        {"Error": {"Code": "InternalServerError", "Message": "private-marker"}},
        "Query",
    )
    response = invoke("/products")
    assert response["statusCode"] == 503
    request_id = response["headers"]["x-request-id"]
    assert UUID(request_id).version == 4
    assert json.loads(response["body"])["error"]["request_id"] == request_id
    output = capsys.readouterr()
    assert json.loads(output.out) == {
        "event": "sales_api_5xx",
        "status": 503,
        "request_id": request_id,
    }
    assert "private-marker" not in json.dumps(response) + output.err + caplog.text
    db.query.side_effect = None
    assert invoke("/products")["statusCode"] == 200
    assert invoke("/products", group=None)["statusCode"] == 401
    assert invoke("/products", group="sales-other-admins")["statusCode"] == 403
    assert capsys.readouterr().out == ""


@pytest.mark.parametrize("status", [499, 500, 599, 600])
def test_signal_bounds_and_untrusted_values(status, capsys):
    response = {"statusCode": status, "headers": {"x-request-id": "private-marker"}}
    with patch.object(entry, "adapter") as factory:
        factory.return_value.return_value = response
        result = entry.handler(EVENT, SimpleNamespace(invoked_function_arn=FUNCTION))
    signal = capsys.readouterr().out
    if 500 <= status <= 599:
        request_id = result["headers"]["x-request-id"]
        assert UUID(request_id).version == 4
        assert json.loads(signal) == {
            "event": "sales_api_5xx",
            "status": status,
            "request_id": request_id,
        }
    else:
        assert not signal


def test_bad_event_gets_fresh_id_without_echoing_client_values(capsys):
    incoming = str(uuid4())
    response = entry.handler(
        {"headers": {"x-request-id": incoming}, "body": "private-marker"}, None
    )
    assert response["statusCode"] == 503
    signal = json.loads(capsys.readouterr().out)
    assert signal["request_id"] != incoming
    assert signal["request_id"] == response["headers"]["x-request-id"]
    assert set(signal) == {"status", "event", "request_id"}
    assert "private-marker" not in json.dumps(signal)
