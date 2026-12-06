"""Explicit local-only CSV bucket initialization; never resets or publishes data."""

import argparse
from pathlib import Path

from botocore.exceptions import BotoCoreError, ClientError

from sales_manager_api.aws import s3_client
from sales_manager_api.settings import ConfigurationError, load_settings


def main():
    parser = argparse.ArgumentParser(description="Initialize a local CSV export bucket")
    parser.add_argument("--env-file", type=Path)
    args = parser.parse_args()
    try:
        settings = load_settings(args.env_file)
        if settings.app_env not in {"local", "test"}:
            raise ConfigurationError("CSV保存先の初期化はlocal/test専用です。")
        client = s3_client(settings)
        try:
            try:
                client.head_bucket(Bucket=settings.s3_export_bucket)
                print("CSV bucket already exists; data retained")
            except ClientError as exc:
                if exc.response.get("Error", {}).get("Code") not in {
                    "404",
                    "NoSuchBucket",
                    "NotFound",
                }:
                    raise
                options = {"Bucket": settings.s3_export_bucket}
                if settings.aws_region != "us-east-1":
                    options["CreateBucketConfiguration"] = {
                        "LocationConstraint": settings.aws_region
                    }
                client.create_bucket(**options)
                print("Local CSV bucket created")
        finally:
            client.close()
    except ConfigurationError, ClientError, BotoCoreError:
        parser.exit(
            1,
            "CSV保存先を初期化できません。ローカルの設定と起動状態を確認してください。\n",
        )


if __name__ == "__main__":
    main()
