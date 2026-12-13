"""Run the isolated browser and dev checks without logging local credentials."""

import json
import shutil
import subprocess
import tempfile
from pathlib import Path
from urllib.request import Request

from sales_manager_api.auth_setup import private_write
from verify_day11_live import (
    HTTP,
    port,
    prepare_development_workspace,
    stop,
    wait_server,
)

ROOT = Path(__file__).resolve().parents[1]


def run_browser(base, pool, out, env):
    node = ROOT / ".tools/node-v24.22.2-darwin-arm64/bin/node"
    browser = out / "browser"
    browser.mkdir(exist_ok=True)
    credentials = browser / "credentials.json"
    private_write(credentials, json.dumps(pool["credentials"]))
    try:
        subprocess.run(
            [str(node), "scripts/verify_day19_web.mjs"],
            cwd=ROOT,
            env={
                **env,
                "DAY19_API_URL": base,
                "DAY19_RESULT_DIR": str(browser),
                "DAY19_CREDENTIALS_PATH": str(credentials),
            },
            check=True,
        )
    finally:
        credentials.unlink(missing_ok=True)
    result = json.loads((browser / "result.json").read_text())
    # Dev runs in a separate copy, never in the user's .next/dev or .env files.
    with tempfile.TemporaryDirectory(prefix="day19-dev-", dir=ROOT / ".cache") as temp:
        workspace = Path(temp)
        prepare_development_workspace(workspace)
        shutil.copytree(ROOT / "apps/web/public", workspace / "public")
        web = f"http://127.0.0.1:{port()}"
        dev = None
        try:
            with (out / "dev.log").open("w") as log:
                dev = subprocess.Popen(
                    [
                        str(node),
                        str(ROOT / "apps/web/node_modules/next/dist/bin/next"),
                        "dev",
                        "--hostname",
                        "127.0.0.1",
                        "--port",
                        web.rsplit(":", 1)[1],
                    ],
                    cwd=workspace,
                    env={**env, "API_BASE_URL": base},
                    stdout=log,
                    stderr=subprocess.STDOUT,
                )
                wait_server(dev, web + "/login")
                with HTTP.open(web + "/login", timeout=30) as response:
                    text = response.read().decode()
                    assert 'class="auth-main"' in text and "<aside" not in text
                    assert 'aria-label="メインナビゲーション"' not in text
                request = Request(
                    web + "/api/auth/login",
                    data=json.dumps(
                        {
                            "username": "demo-admin",
                            "password": pool["credentials"]["demo-admin"],
                        }
                    ).encode(),
                    headers={"Content-Type": "application/json", "Origin": web},
                )
                with HTTP.open(request, timeout=30) as response:
                    cookie = response.headers["Set-Cookie"].split(";")[0]
                    assert json.load(response) == {"ok": True}
                with HTTP.open(
                    Request(web + "/", headers={"Cookie": cookie}), timeout=30
                ) as response:
                    text = response.read().decode()
                    assert response.status == 200 and "コーヒー" in text
                    assert (
                        "<aside" in text and 'aria-label="メインナビゲーション"' in text
                    )
                request = Request(
                    web + "/api/auth/logout",
                    data=b"{}",
                    headers={
                        "Content-Type": "application/json",
                        "Origin": web,
                        "Cookie": cookie,
                    },
                )
                with HTTP.open(request, timeout=30) as response:
                    assert response.status == 200
                result["checks"].append(
                    "isolated_development_login_authenticated_ssr_and_logout"
                )
        finally:
            stop(dev)
    result["check_count"] = len(result["checks"])
    result["isolated_development_workspace"] = True
    (out / "browser-and-dev-result.json").write_text(
        json.dumps(result, indent=2) + "\n"
    )
    return result
