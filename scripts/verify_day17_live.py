"""CSV export UI with a real API and MiniStack in a disposable table."""

import hashlib
import json
import os
import shutil
import socket
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.error import URLError
from urllib.request import ProxyHandler, Request, build_opener
from uuid import uuid4

from sales_manager_api.aws import dynamodb_client, s3_client
from sales_manager_api.bootstrap import ensure_table
from sales_manager_api.settings import Settings
from verify_day11_live import prepare_development_workspace

ROOT = Path(__file__).resolve().parents[1]
HTTP = build_opener(ProxyHandler({}))


def verify():
    out = ROOT / ".cache/day17-live"
    out.mkdir(parents=True, exist_ok=True)
    (out / "result.json").unlink(missing_ok=True)
    node = ROOT / ".tools/node-v24.22.2-darwin-arm64/bin/node"
    if not node.is_file():
        node = Path(shutil.which("node") or "")
    if not node.is_file():
        raise RuntimeError("Node.js 24 is required")
    table = "sales-manager-test-day17-" + uuid4().hex[:12]
    settings = Settings(
        APP_ENV="test",
        DYNAMODB_TABLE=table,
        S3_EXPORT_BUCKET=table,
        STORE_ID="demo",
        AWS_REGION="ap-northeast-1",
        AWS_ENDPOINT_URL="http://127.0.0.1:4566",
    )
    sdk = dynamodb_client(settings)
    s3 = s3_client(settings)
    bucket_created = False
    created, api, dev = False, None, None
    with socket.socket() as bound:
        bound.bind(("127.0.0.1", 0))
        port = bound.getsockname()[1]
    api_url = f"http://127.0.0.1:{port}"
    env = {
        **os.environ,
        "APP_ENV": "test",
        "DYNAMODB_TABLE": table,
        "S3_EXPORT_BUCKET": table,
        "STORE_ID": "demo",
        "AWS_REGION": "ap-northeast-1",
        "AWS_ENDPOINT_URL": "http://127.0.0.1:4566",
        "DAY17_API_URL": api_url,
        "DAY17_RESULT_DIR": ".cache/day17-live/browser",
    }
    try:
        assert ensure_table(sdk, settings), "Unexpected existing verification table"
        created = True
        assert table not in {b["Name"] for b in s3.list_buckets()["Buckets"]}
        s3.create_bucket(
            Bucket=table,
            CreateBucketConfiguration={"LocationConstraint": settings.aws_region},
        )
        bucket_created = True
        with (out / "api.log").open("w") as log:
            api = subprocess.Popen(
                [
                    str(ROOT / "apps/api/.venv/bin/sales-manager-api"),
                    "--env-file",
                    "apps/api/.env.example",
                    "--port",
                    str(port),
                ],
                cwd=ROOT,
                env=env,
                stdout=log,
                stderr=subprocess.STDOUT,
            )
            deadline = time.monotonic() + 30
            while time.monotonic() < deadline:
                if api.poll() is not None:
                    raise RuntimeError("API exited; inspect .cache/day17-live/api.log")
                try:
                    with HTTP.open(api_url + "/health", timeout=3) as response:
                        if response.status == 200:
                            break
                except URLError, TimeoutError, ConnectionError:
                    pass
                time.sleep(0.1)
            else:
                raise RuntimeError("API startup timed out")
            subprocess.run(
                [str(node), "scripts/verify_day17_web.mjs"],
                cwd=ROOT,
                env=env,
                check=True,
            )
            result = json.loads((out / "browser/result.json").read_text())
            assert result["synthetic_api"] is False
            # Create and download the same CSV in dev without sharing the user's
            # .next/dev lock or copying their .env.local.
            with tempfile.TemporaryDirectory(prefix="dev-", dir=out) as directory:
                workspace = Path(directory)
                prepare_development_workspace(workspace)
                with socket.socket() as bound:
                    bound.bind(("127.0.0.1", 0))
                    dev_port = bound.getsockname()[1]
                dev_url = f"http://127.0.0.1:{dev_port}"
                with (out / "dev.log").open("w") as dev_log:
                    dev = subprocess.Popen(
                        [
                            str(node),
                            "node_modules/next/dist/bin/next",
                            "dev",
                            "--hostname",
                            "127.0.0.1",
                            "--port",
                            str(dev_port),
                        ],
                        cwd=workspace,
                        env={**env, "API_BASE_URL": api_url},
                        stdout=dev_log,
                        stderr=subprocess.STDOUT,
                    )
                    try:
                        deadline = time.monotonic() + 60
                        while time.monotonic() < deadline:
                            if dev.poll() is not None:
                                raise RuntimeError("Development server exited")
                            try:
                                with HTTP.open(
                                    dev_url + "/exports?start_date=2025-12-31"
                                    "&end_date=2026-01-03",
                                    timeout=5,
                                ) as response:
                                    if (
                                        response.status == 200
                                        and "売上CSV出力" in response.read().decode()
                                    ):
                                        break
                            except URLError, TimeoutError, ConnectionError:
                                pass
                            time.sleep(0.1)
                        else:
                            raise RuntimeError("Development server startup timed out")
                        criteria = {
                            "start_date": "2025-12-31",
                            "end_date": "2026-01-03",
                        }
                        req = Request(
                            dev_url + "/api/exports",
                            method="POST",
                            headers={
                                "Origin": dev_url,
                                "Content-Type": "application/json",
                                "Idempotency-Key": str(uuid4()),
                            },
                            data=json.dumps(criteria).encode(),
                        )
                        with HTTP.open(req, timeout=30) as response:
                            saved = json.load(response)
                            assert response.status == 200 and saved["ok"] is True
                            job = saved["job"]
                            assert (
                                job["amount_yen"],
                                job["sale_count"],
                                job["quantity"],
                                job["row_count"],
                            ) == (1430, 3, 4, 4)
                        with HTTP.open(
                            dev_url + "/api/exports/" + job["job_id"] + "/download",
                            timeout=20,
                        ) as response:
                            body = response.read()
                            assert response.status == 200 and body.startswith(
                                b"\xef\xbb\xbf"
                            )
                            assert (
                                len(body) == job["byte_size"]
                                and hashlib.sha256(body).hexdigest() == job["sha256"]
                            )
                    finally:
                        dev.terminate()
                        try:
                            dev.wait(timeout=10)
                        except subprocess.TimeoutExpired:
                            dev.kill()
                            dev.wait(timeout=5)
            result["checks"].append(
                "isolated_development_create_download_same_origin_and_csv_digest"
            )
            result["check_count"] = len(result["checks"])
            result["isolated_development_workspace"] = True
    finally:
        if api is not None and api.poll() is None:
            api.terminate()
            try:
                api.wait(timeout=10)
            except subprocess.TimeoutExpired:
                api.kill()
                api.wait(timeout=5)
        try:
            if created:
                sdk.delete_table(TableName=table)
        finally:
            try:
                if bucket_created:
                    for item in s3.list_objects_v2(Bucket=table).get("Contents", []):
                        s3.delete_object(Bucket=table, Key=item["Key"])
                    s3.delete_bucket(Bucket=table)
            finally:
                sdk.close()
                s3.close()
    result["temporary_table_deleted"] = True
    result["temporary_bucket_deleted"] = True
    (out / "result.json").write_text(json.dumps(result, indent=2) + "\n")
    return result


if __name__ == "__main__":
    print(json.dumps(verify(), indent=2))
