"""Sales UI with a real API and MiniStack in a disposable table."""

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

from sales_manager_api.aws import dynamodb_client
from sales_manager_api.bootstrap import ensure_table
from sales_manager_api.settings import Settings
from verify_day11_live import prepare_development_workspace

ROOT = Path(__file__).resolve().parents[1]
HTTP = build_opener(ProxyHandler({}))


def verify():
    out = ROOT / ".cache/day14-live"
    out.mkdir(parents=True, exist_ok=True)
    (out / "result.json").unlink(missing_ok=True)
    node = ROOT / ".tools/node-v24.22.2-darwin-arm64/bin/node"
    if not node.is_file():
        node = Path(shutil.which("node") or "")
    if not node.is_file():
        raise RuntimeError("Node.js 24 is required")
    table = "sales-manager-test-day14-" + uuid4().hex[:12]
    settings = Settings(
        APP_ENV="test",
        DYNAMODB_TABLE=table,
        STORE_ID="demo",
        AWS_REGION="ap-northeast-1",
        AWS_ENDPOINT_URL="http://127.0.0.1:4566",
    )
    sdk = dynamodb_client(settings)
    created, api, dev = False, None, None
    with socket.socket() as bound:
        bound.bind(("127.0.0.1", 0))
        port = bound.getsockname()[1]
    api_url = f"http://127.0.0.1:{port}"
    env = {
        **os.environ,
        "APP_ENV": "test",
        "DYNAMODB_TABLE": table,
        "STORE_ID": "demo",
        "AWS_REGION": "ap-northeast-1",
        "AWS_ENDPOINT_URL": "http://127.0.0.1:4566",
        "DAY14_API_URL": api_url,
        "DAY14_RESULT_DIR": ".cache/day14-live/browser",
    }
    try:
        assert ensure_table(sdk, settings), "Unexpected existing verification table"
        created = True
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
                    raise RuntimeError("API exited; inspect .cache/day14-live/api.log")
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
                [str(node), "scripts/verify_day14_web.mjs"],
                cwd=ROOT,
                env=env,
                check=True,
            )
            result = json.loads((out / "browser/result.json").read_text())
            assert result["synthetic_api"] is False
            # Validate the public Host/Origin in dev as well, without sharing
            # the user's .next/dev lock or copying their .env.local.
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
                                    dev_url + "/sales/new", timeout=5
                                ) as response:
                                    if (
                                        response.status == 200
                                        and "税込実売単価" in response.read().decode()
                                    ):
                                        break
                            except URLError, TimeoutError, ConnectionError:
                                pass
                            time.sleep(0.1)
                        else:
                            raise RuntimeError("Development server startup timed out")
                        with HTTP.open(
                            api_url + "/sales?start_date=2026-01-01&end_date=2026-01-31"
                            "&status=confirmed&limit=1",
                            timeout=5,
                        ) as response:
                            sale_id = json.load(response)["items"][0]["id"]
                        with HTTP.open(
                            api_url + "/sales/" + sale_id, timeout=5
                        ) as response:
                            current = json.load(response)
                        mutation = Request(
                            dev_url + "/api/sales/" + sale_id,
                            method="PATCH",
                            headers={
                                "Origin": dev_url,
                                "Content-Type": "application/json",
                                "Idempotency-Key": str(uuid4()),
                                "If-Match": f'"v{current["version"]}"',
                            },
                            data=json.dumps(
                                {
                                    "sale_date": current["sale_date"],
                                    "lines": [
                                        {
                                            k: line[k]
                                            for k in [
                                                "line_id",
                                                "product_id",
                                                "unit_price_yen",
                                                "quantity",
                                            ]
                                        }
                                        for line in current["lines"]
                                    ],
                                    "reason": "開発モード訂正確認",
                                }
                            ).encode(),
                        )
                        with HTTP.open(mutation, timeout=15) as response:
                            value = json.load(response)
                            assert response.status == 200 and value["ok"] is True
                            assert value["sale"]["version"] == current["version"] + 1
                        cancellation = Request(
                            dev_url + "/api/sales/" + sale_id + "/cancel",
                            method="POST",
                            headers={
                                "Origin": dev_url,
                                "Content-Type": "application/json",
                                "Idempotency-Key": str(uuid4()),
                                "If-Match": f'"v{value["sale"]["version"]}"',
                            },
                            data=json.dumps({"reason": "開発モード取消確認"}).encode(),
                        )
                        with HTTP.open(cancellation, timeout=15) as response:
                            assert (
                                response.status == 200
                                and json.load(response)["ok"] is True
                            )
                        with HTTP.open(
                            api_url + "/sales/" + sale_id, timeout=5
                        ) as response:
                            saved = json.load(response)
                            assert saved["status"] == "cancelled"
                            assert saved["version"] == current["version"] + 2
                            assert (
                                saved["total_amount_yen"] == current["total_amount_yen"]
                            )
                    finally:
                        dev.terminate()
                        try:
                            dev.wait(timeout=10)
                        except subprocess.TimeoutExpired:
                            dev.kill()
                            dev.wait(timeout=5)
            result["checks"].append(
                "isolated_development_same_origin_correction_cancel_and_saved_versions"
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
            sdk.close()
    result["temporary_table_deleted"] = True
    (out / "result.json").write_text(json.dumps(result, indent=2) + "\n")
    return result


if __name__ == "__main__":
    print(json.dumps(verify(), indent=2))
