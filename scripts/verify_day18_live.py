"""Production Chrome and isolated development BFF with real API/MiniStack."""

import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from urllib.request import Request
from uuid import uuid4

from sales_manager_api.aws import dynamodb_client
from sales_manager_api.bootstrap import ensure_table
from sales_manager_api.settings import Settings
from verify_day11_live import port, prepare_development_workspace, stop, wait_server
from verify_day18_imports import HTTP, post

ROOT = Path(__file__).resolve().parents[1]


def verify():
    out = ROOT / ".cache/day18-live"
    out.mkdir(parents=True, exist_ok=True)
    (out / "result.json").unlink(missing_ok=True)
    table = "sales-manager-test-day18-" + uuid4().hex[:12]
    settings = Settings(
        APP_ENV="test",
        DYNAMODB_TABLE=table,
        STORE_ID="demo",
        AWS_REGION="ap-northeast-1",
        AWS_ENDPOINT_URL="http://127.0.0.1:4566",
    )
    sdk = dynamodb_client(settings)
    created = False
    api = dev = None
    node = ROOT / ".tools/node-v24.22.2-darwin-arm64/bin/node"
    if not node.is_file():
        node = Path(shutil.which("node") or "")
    if not node.is_file():
        raise RuntimeError("Node.js 24 required")
    api_url = f"http://127.0.0.1:{port()}"
    env = {
        **os.environ,
        "APP_ENV": "test",
        "DYNAMODB_TABLE": table,
        "STORE_ID": "demo",
        "AWS_REGION": "ap-northeast-1",
        "AWS_ENDPOINT_URL": "http://127.0.0.1:4566",
        "DAY18_API_URL": api_url,
        "DAY18_RESULT_DIR": ".cache/day18-live/browser",
    }
    try:
        created = ensure_table(sdk, settings)
        assert created, "Unexpected existing table"
        with (out / "api.log").open("w") as log:
            api = subprocess.Popen(
                [
                    str(ROOT / "apps/api/.venv/bin/sales-manager-api"),
                    "--env-file",
                    "apps/api/.env.example",
                    "--port",
                    api_url.rsplit(":", 1)[1],
                ],
                cwd=ROOT,
                env=env,
                stdout=log,
                stderr=subprocess.STDOUT,
            )
            wait_server(api, api_url + "/health")
            subprocess.run(
                [str(node), "scripts/verify_day18_web.mjs"],
                cwd=ROOT,
                env=env,
                check=True,
            )
            result = json.loads((out / "browser/result.json").read_text())
            with tempfile.TemporaryDirectory(
                prefix="day18-dev-", dir=ROOT / ".cache"
            ) as temp:
                workspace = Path(temp)
                prepare_development_workspace(workspace)
                shutil.copytree(ROOT / "apps/web/public", workspace / "public")
                web_url = f"http://127.0.0.1:{port()}"
                with (out / "dev.log").open("w") as devlog:
                    dev = subprocess.Popen(
                        [
                            str(node),
                            str(ROOT / "apps/web/node_modules/next/dist/bin/next"),
                            "dev",
                            "--hostname",
                            "127.0.0.1",
                            "--port",
                            web_url.rsplit(":", 1)[1],
                        ],
                        cwd=workspace,
                        env={**env, "API_BASE_URL": api_url},
                        stdout=devlog,
                        stderr=subprocess.STDOUT,
                    )
                    wait_server(dev, web_url + "/imports", timeout=60)
                    text = (
                        (ROOT / "apps/web/public/sales-import-template.csv")
                        .read_bytes()
                        .decode()
                        .replace("SAMPLE-", "DEV-")
                    )

                    def bff(path, body, key=None):
                        req = Request(
                            web_url + path,
                            data=json.dumps(body).encode(),
                            headers={
                                "Content-Type": "application/json",
                                "Origin": web_url,
                                **({"Idempotency-Key": key} if key else {}),
                            },
                        )
                        with HTTP.open(req, timeout=30) as response:
                            assert response.status == 200
                            return json.load(response)

                    p = bff("/api/imports/preview", {"csv_text": text})
                    assert p["ok"] and p["value"]["created_sale_count"] == 2
                    body = {
                        "csv_text": text,
                        "preview_hash": p["value"]["preview_hash"],
                    }
                    key = str(uuid4())
                    saved = bff("/api/imports", body, key)
                    assert (
                        saved["value"]["amount_yen"] == 1980 and not saved["replayed"]
                    )
                    assert bff("/api/imports", body, key)["replayed"]
                    assert (
                        post(api_url, "/imports/sales/preview", {"csv_text": text})[2][
                            "duplicate_sale_count"
                        ]
                        == 2
                    )
                    result["checks"].append(
                        "isolated_development_mode_preview_commit_retry_and_real_persistence"
                    )
                    stop(dev)
                    dev = None
            result.update(
                check_count=len(result["checks"]),
                temporary_api_stopped=True,
                temporary_table_deleted=True,
                isolated_development_workspace=True,
            )
        (out / "result.json").write_text(
            json.dumps(result, ensure_ascii=False, indent=2) + "\n"
        )
        return result
    finally:
        stop(dev)
        stop(api)
        if created:
            sdk.delete_table(TableName=table)
            sdk.get_waiter("table_not_exists").wait(
                TableName=table, WaiterConfig={"Delay": 1, "MaxAttempts": 30}
            )
        sdk.close()


if __name__ == "__main__":
    print(json.dumps(verify(), ensure_ascii=False, indent=2))
