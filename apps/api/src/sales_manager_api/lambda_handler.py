"""Only the private Lambda entry point enables AWS authentication and storage."""

import json
import os
import re
from functools import cache
from uuid import uuid4

from mangum import Mangum

from sales_manager_api.app import create_app
from sales_manager_api.aws import signing_secret
from sales_manager_api.settings import load_settings


def deployment_key(settings, function_arn: str, env) -> str:
    """Check the deployment before any call to the AWS SDK."""
    name = env.get("AWS_LAMBDA_FUNCTION_NAME", "")
    region = settings.aws_region
    match = re.fullmatch(
        r"arn:aws:lambda:ap-northeast-1:([0-9]{12}):function:([a-z][a-z0-9-]{0,59})-api",
        function_arn,
    )
    if (
        not match
        or settings.app_env != "aws"
        or region != "ap-northeast-1"
        or settings.store_id != "demo"
        or name != match[2] + "-api"
        or not env.get("AWS_LAMBDA_RUNTIME_API")
        or any(k.startswith("AWS_ENDPOINT_URL") for k in env)
        or any(
            env.get(k)
            for k in (
                "AWS_PROFILE",
                "AWS_DEFAULT_PROFILE",
                "AWS_SHARED_CREDENTIALS_FILE",
            )
        )
        or not all(
            env.get(k)
            for k in ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN")
        )
    ):
        raise ValueError("Invalid Lambda environment")
    stack = match[2]
    secret = env.get("CURSOR_SECRET_ARN", "")
    if (
        not settings.dynamodb_table.startswith(stack + "-Sales-")
        or settings.s3_export_bucket.startswith(
            ("sales-manager-test-", "sales-manager-local-")
        )
        or "s3_export_bucket" not in settings.model_fields_set
        or not re.fullmatch(r"ap-northeast-1_[a-zA-Z0-9]+", settings.cognito_pool_id)
        or not re.fullmatch(r"[a-zA-Z0-9]+", settings.cognito_client_id)
        or not re.fullmatch(
            rf"arn:aws:secretsmanager:{region}:{match[1]}:secret:[A-Za-z0-9/_+=.@-]+",
            secret,
        )
    ):
        raise ValueError("Incomplete AWS configuration")
    return secret


@cache
def adapter(function_arn: str):
    settings = load_settings()
    arn = deployment_key(settings, function_arn, os.environ)
    value = signing_secret(settings, arn)
    if not re.fullmatch(r"[A-Za-z0-9]{64}", value):
        raise ValueError("Invalid cursor secret")
    app = create_app(settings, signing_key=value.encode("ascii"))
    return Mangum(app, lifespan="off", text_mime_types=["application/json"])


def handler(event, context):
    # No logging of the event, credentials, bearer token, body or SDK error.
    try:
        if event.get("version") != "2.0" or "http" not in event["requestContext"]:
            raise ValueError
        response = adapter(context.invoked_function_arn)(event, context)
    except Exception:
        response = {
            "statusCode": 503,
            "headers": {
                "content-type": "application/json",
                "cache-control": "no-store",
            },
            "isBase64Encoded": False,
            "body": '{"error":{"code":"SERVICE_UNAVAILABLE"}}',
        }

    status = response["statusCode"]
    if 500 <= status < 600:
        # The middleware supplies a UUID. A startup failure bypasses it.
        headers = response.setdefault("headers", {})
        request_id = headers.get("x-request-id")
        if not isinstance(request_id, str) or not re.fullmatch(
            r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}",
            request_id,
        ):
            request_id = headers["x-request-id"] = str(uuid4())
        print(
            json.dumps(
                {
                    "event": "sales_api_5xx",
                    "status": status,
                    "request_id": request_id,
                }
            )
        )
    return response
