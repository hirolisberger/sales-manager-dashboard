"""Prepare dedicated local review data; never reset existing pools or stores."""

import argparse
import json
import os
import secrets
from pathlib import Path
from uuid import uuid4

from sales_manager_api.aws import cognito_client, dynamodb_client, s3_client
from sales_manager_api.bootstrap import ensure_table
from sales_manager_api.cursors import ProductCursors
from sales_manager_api.product_models import ProductCreate
from sales_manager_api.products import ProductService
from sales_manager_api.repository import DynamoRepository
from sales_manager_api.settings import Settings


def create_pool(settings, name):
    sdk = cognito_client(settings)
    pool = None
    try:
        pool = sdk.create_user_pool(
            PoolName=name, AdminCreateUserConfig={"AllowAdminCreateUserOnly": True}
        )["UserPool"]["Id"]
        client = sdk.create_user_pool_client(
            UserPoolId=pool,
            ClientName=name,
            GenerateSecret=False,
            ExplicitAuthFlows=["ALLOW_USER_PASSWORD_AUTH"],
            AccessTokenValidity=15,
            TokenValidityUnits={"AccessToken": "minutes"},
        )["UserPoolClient"]["ClientId"]
        for group in [f"sales-{settings.store_id}-admins", "sales-other-admins"]:
            sdk.create_group(UserPoolId=pool, GroupName=group)
        credentials = {}
        for username, group in [
            ("demo-admin", f"sales-{settings.store_id}-admins"),
            ("demo-admin-2", f"sales-{settings.store_id}-admins"),
            ("demo-viewer", None),
            ("demo-other-store", "sales-other-admins"),
        ]:
            password = "Local-" + secrets.token_urlsafe(24) + "!aA9"
            sdk.admin_create_user(
                UserPoolId=pool, Username=username, MessageAction="SUPPRESS"
            )
            sdk.admin_set_user_password(
                UserPoolId=pool, Username=username, Password=password, Permanent=True
            )
            if group:
                sdk.admin_add_user_to_group(
                    UserPoolId=pool, Username=username, GroupName=group
                )
            credentials[username] = password
        return {"pool_id": pool, "client_id": client, "credentials": credentials}
    except Exception:
        if pool:
            sdk.delete_user_pool(UserPoolId=pool)
        raise
    finally:
        sdk.close()


def seed_products(sdk, settings):
    service = ProductService(
        DynamoRepository(sdk, settings.dynamodb_table, settings.store_id),
        ProductCursors(secrets.token_bytes(32)),
        actor="setup",
    )
    for code, name, price in [("COFFEE", "コーヒー", 550), ("TEA", "紅茶", 330)]:
        service.create(
            ProductCreate(code=code, name=name, default_unit_price_yen=price),
            str(uuid4()),
        )


def private_write(path, content):
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "w") as stream:
        stream.write(content)


def prepare_review(output):
    root = Path.cwd().resolve()
    if not (root / "apps/api/pyproject.toml").is_file():
        raise ValueError("Run from the project root")
    output = output.resolve()
    if not output.is_relative_to(root / ".cache"):
        raise ValueError("Output must be under project .cache")
    settings = Settings(
        APP_ENV="test",
        DYNAMODB_TABLE="sales-manager-test-day19-review",
        S3_EXPORT_BUCKET="sales-manager-test-day19-review",
        STORE_ID="demo",
        AWS_REGION="ap-northeast-1",
        AWS_ENDPOINT_URL="http://127.0.0.1:4566",
    )
    db = dynamodb_client(settings)
    cognito = cognito_client(settings)
    s3 = s3_client(settings)
    created = False
    pool = None
    bucket_created = False
    try:
        metadata = output / "manifest.json"
        if metadata.exists():
            value = json.loads(metadata.read_text())
            assert (
                value["table"] == settings.dynamodb_table
                and value["bucket"] == settings.s3_export_bucket
            )
            assert (output / "credentials.json").is_file() and (
                output / "api.env"
            ).is_file()
            assert value["pool_id"].startswith(settings.aws_region + "_")
            cognito.describe_user_pool(UserPoolId=value["pool_id"])
            db.describe_table(TableName=settings.dynamodb_table)
            s3.head_bucket(Bucket=settings.s3_export_bucket)
            return {
                "prepared": False,
                "message": "既存の確認用アカウントとデータを保持しました。",
            }
        if output.exists() and any(output.iterdir()):
            raise ValueError("Existing output directory must not be overwritten")
        if settings.dynamodb_table in db.list_tables()[
            "TableNames"
        ] or settings.s3_export_bucket in {
            b["Name"] for b in s3.list_buckets()["Buckets"]
        }:
            raise ValueError(
                "Existing resources without a manifest must not be overwritten"
            )
        created = ensure_table(db, settings)
        s3.create_bucket(
            Bucket=settings.s3_export_bucket,
            CreateBucketConfiguration={"LocationConstraint": settings.aws_region},
        )
        bucket_created = True
        seed_products(db, settings)
        value = create_pool(settings, "day19-review-" + uuid4().hex[:12])
        pool = value["pool_id"]
        output.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chmod(output, 0o700)
        private_write(
            output / "credentials.json",
            json.dumps(value["credentials"], indent=2) + "\n",
        )
        env = {
            "APP_ENV": "local",
            "AWS_REGION": settings.aws_region,
            "AWS_ENDPOINT_URL": settings.endpoint_url,
            "DYNAMODB_TABLE": settings.dynamodb_table,
            "S3_EXPORT_BUCKET": settings.s3_export_bucket,
            "STORE_ID": settings.store_id,
            "COGNITO_POOL_ID": pool,
            "COGNITO_CLIENT_ID": value["client_id"],
        }
        private_write(
            output / "api.env", "".join(k + "=" + v + "\n" for k, v in env.items())
        )
        private_write(
            metadata,
            json.dumps(
                {
                    "pool_id": pool,
                    "table": settings.dynamodb_table,
                    "bucket": settings.s3_export_bucket,
                },
                indent=2,
            )
            + "\n",
        )
        return {
            "prepared": True,
            "products": 2,
            "sales": 0,
            "accounts": 4,
            "message": (
                "ローカル専用のログイン情報は指定ディレクトリの"
                "credentials.jsonで確認してください。"
            ),
        }
    except Exception:
        if pool:
            cognito.delete_user_pool(UserPoolId=pool)
        if bucket_created:
            s3.delete_bucket(Bucket=settings.s3_export_bucket)
        if created:
            db.delete_table(TableName=settings.dynamodb_table)
        raise
    finally:
        db.close()
        cognito.close()
        s3.close()


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Prepare Day 19 local review accounts/data"
    )
    parser.add_argument("--output-dir", type=Path, default=Path(".cache/day19-review"))
    args = parser.parse_args(argv)
    try:
        result = prepare_review(args.output_dir)
    except Exception:
        parser.error(
            "確認用データを準備できません。MiniStack・保存先・既存ファイルを確認してください。"
        )
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
