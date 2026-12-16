"""Own and remove disposable local resources; run HTTP and real-form E2E checks."""

import argparse
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

from botocore.exceptions import BotoCoreError, ClientError
from day20_workflow import verify_api
from sales_manager_api.auth_setup import create_pool, private_write
from sales_manager_api.aws import cognito_client, dynamodb_client, s3_client
from sales_manager_api.bootstrap import ensure_table
from sales_manager_api.settings import Settings
from verify_day11_live import port, prepare_development_workspace
from verify_day11_live import wait_server as wait_until_ready

ROOT = Path(__file__).resolve().parents[1]


def wait_local_server(process, url):
    try:
        wait_until_ready(process, url)
    except RuntimeError:
        raise RuntimeError(
            "Day20 server startup failed; inspect .cache/day20-e2e logs"
        ) from None


def stop_group(process):
    """Only called for children started in a new session by this runner."""
    if process is None:
        return
    try:
        os.killpg(process.pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
    try:
        process.wait(timeout=10)
    except subprocess.TimeoutExpired:
        pass
    # A completed runner can still have Chrome or build-worker descendants.
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    process.wait(timeout=5)


def run_child(command, *, cwd, env, timeout, stdout):
    process = subprocess.Popen(
        command,
        cwd=cwd,
        env=env,
        text=True,
        stdout=stdout,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    try:
        output, _ = process.communicate(timeout=timeout)
        return subprocess.CompletedProcess(command, process.returncode, output or "")
    finally:
        stop_group(process)


def safe_output(text, passwords):
    for password in passwords:
        text = text.replace(password, "[REDACTED]")
    text = re.sub(
        r"eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+", "[JWT REDACTED]", text
    )
    return re.sub(r"sales_session=[^\s;\"']+", "sales_session=[REDACTED]", text)


def child_environment(base, settings, pool):
    # Ignore user-selected profiles, endpoints, app stores and test framework knobs.
    prefixes = ("AWS_", "APP_", "COGNITO_", "DYNAMODB_", "S3_", "DAY20_", "PLAYWRIGHT_")
    env = {
        k: v
        for k, v in base.items()
        if not k.startswith(prefixes) and k not in {"STORE_ID", "NODE_OPTIONS"}
    }
    return {
        **env,
        "APP_ENV": "test",
        "STORE_ID": "demo",
        "AWS_REGION": settings.aws_region,
        "AWS_ENDPOINT_URL": settings.endpoint_url,
        "DYNAMODB_TABLE": settings.dynamodb_table,
        "S3_EXPORT_BUCKET": settings.s3_export_bucket,
        "COGNITO_POOL_ID": pool["pool_id"],
        "COGNITO_CLIENT_ID": pool["client_id"],
        "NEXT_TELEMETRY_DISABLED": "1",
    }


@contextmanager
def browser_environment(env):
    # Chrome puts its singleton socket under TMPDIR. A Linux checkout path
    # plus the socket name can exceed the Unix socket path limit.
    if sys.platform != "linux":
        yield env
        return
    with tempfile.TemporaryDirectory(prefix="pw-", dir="/tmp") as short_tmp:
        yield {**env, "TMPDIR": short_tmp}


@contextmanager
def resources(cleanup):
    name = "sales-manager-test-day20-" + uuid4().hex[:12]
    settings = Settings(
        APP_ENV="test",
        STORE_ID="demo",
        AWS_REGION="ap-northeast-1",
        AWS_ENDPOINT_URL="http://127.0.0.1:4566",
        DYNAMODB_TABLE=name,
        S3_EXPORT_BUCKET=name,
    )
    db, s3, cognito = (
        dynamodb_client(settings),
        s3_client(settings),
        cognito_client(settings),
    )
    table = bucket = False
    pool = None
    try:
        assert ensure_table(db, settings), "Unexpected existing verification table"
        table = True
        s3.create_bucket(
            Bucket=name,
            CreateBucketConfiguration={"LocationConstraint": settings.aws_region},
        )
        bucket = True
        pool = create_pool(settings, "day20-test-" + uuid4().hex[:12])
        yield settings, pool
    finally:
        errors = []
        if pool:
            try:
                cognito.delete_user_pool(UserPoolId=pool["pool_id"])
                cleanup.append("temporary_cognito_pool_deleted")
            except (BotoCoreError, ClientError) as error:
                errors.append(error)
        if bucket:
            try:
                for page in s3.get_paginator("list_objects_v2").paginate(Bucket=name):
                    for item in page.get("Contents", []):
                        s3.delete_object(Bucket=name, Key=item["Key"])
                s3.delete_bucket(Bucket=name)
                cleanup.append("temporary_s3_objects_and_bucket_deleted")
            except (BotoCoreError, ClientError) as error:
                errors.append(error)
        if table:
            try:
                db.delete_table(TableName=name)
                db.get_waiter("table_not_exists").wait(
                    TableName=name, WaiterConfig={"Delay": 1, "MaxAttempts": 30}
                )
                cleanup.append("temporary_dynamodb_table_deleted")
            except (BotoCoreError, ClientError) as error:
                errors.append(error)
        for sdk in (db, s3, cognito):
            sdk.close()
        if errors:
            raise ExceptionGroup("Day20 cleanup failed", errors)


def verify(*, api_only=False):
    out = ROOT / ".cache/day20-e2e"
    out.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(out, 0o700)
    for filename in ["result.json", "api.log", "web.log", "build.log", "browser.log"]:
        (out / filename).unlink(missing_ok=True)
    cleanup, checks = [], []
    result = {
        "status": "failed",
        "real_ministack": True,
        "real_aws": False,
        "cleanup": cleanup,
    }
    try:
        with tempfile.TemporaryDirectory(
            prefix="day20-run-", dir=ROOT / ".cache"
        ) as directory:
            temporary = Path(directory)
            (temporary / "runtime-tmp").mkdir()
            with resources(cleanup) as (settings, pool):
                api, web = None, None
                api_url = f"http://127.0.0.1:{port()}"
                env = child_environment(os.environ, settings, pool)
                env["TMPDIR"] = str(temporary / "runtime-tmp")
                with (
                    (temporary / "api.log").open("w") as api_log,
                    (temporary / "web.log").open("w") as web_log,
                ):
                    try:
                        api = subprocess.Popen(
                            [
                                sys.executable,
                                "-m",
                                "sales_manager_api",
                                "--env-file",
                                "apps/api/.env.example",
                                "--port",
                                api_url.rsplit(":", 1)[1],
                            ],
                            cwd=ROOT,
                            env=env,
                            stdout=api_log,
                            stderr=subprocess.STDOUT,
                            start_new_session=True,
                        )
                        wait_local_server(api, api_url + "/health")
                        checks = verify_api(
                            api_url,
                            {
                                "username": "demo-admin",
                                "password": pool["credentials"]["demo-admin"],
                            },
                        )
                        if not api_only:
                            workspace = temporary / "web"
                            workspace.mkdir()
                            prepare_development_workspace(workspace)
                            shutil.copytree(
                                ROOT / "apps/web/public", workspace / "public"
                            )
                            shutil.copytree(ROOT / "apps/web/e2e", workspace / "e2e")
                            shutil.copy2(
                                ROOT / "apps/web/playwright.config.ts",
                                workspace / "playwright.config.ts",
                            )
                            node = shutil.which("node")
                            if not node:
                                raise RuntimeError("Node.js 24 must be on PATH")
                            next_cli = str(
                                ROOT / "apps/web/node_modules/next/dist/bin/next"
                            )
                            web_url = f"http://127.0.0.1:{port()}"
                            credentials = temporary / "credentials.json"
                            private_write(credentials, json.dumps(pool["credentials"]))
                            env.update(
                                API_BASE_URL=api_url,
                                DAY20_WEB_URL=web_url,
                                DAY20_CREDENTIALS_PATH=str(credentials),
                                DAY20_PRIVATE_DIR=str(temporary),
                            )
                            with (temporary / "build.log").open("w") as build_log:
                                built = run_child(
                                    [node, next_cli, "build"],
                                    cwd=workspace,
                                    env=env,
                                    stdout=build_log,
                                    timeout=240,
                                )
                                if built.returncode:
                                    raise RuntimeError(
                                        "Isolated build failed; inspect "
                                        ".cache/day20-e2e/build.log"
                                    )
                            web = subprocess.Popen(
                                [
                                    node,
                                    next_cli,
                                    "start",
                                    "--hostname",
                                    "127.0.0.1",
                                    "--port",
                                    web_url.rsplit(":", 1)[1],
                                ],
                                cwd=workspace,
                                env=env,
                                stdout=web_log,
                                stderr=subprocess.STDOUT,
                                start_new_session=True,
                            )
                            wait_local_server(web, web_url + "/login")
                            command = [
                                node,
                                str(ROOT / "apps/web/node_modules/playwright/cli.js"),
                                "test",
                            ]
                            with browser_environment(env) as browser_env:
                                run = run_child(
                                    command,
                                    cwd=workspace,
                                    env=browser_env,
                                    stdout=subprocess.PIPE,
                                    timeout=360,
                                )
                            (out / "browser.log").write_text(
                                safe_output(run.stdout, pool["credentials"].values())
                            )
                            report = json.loads(
                                (temporary / "browser-result.json").read_text()
                            )
                            result["browser"] = report
                            if (
                                run.returncode
                                or report["status"] != "passed"
                                or report["test_count"] != 4
                                or any(t["status"] != "passed" for t in report["tests"])
                            ):
                                raise RuntimeError(
                                    "Browser verification failed; inspect "
                                    ".cache/day20-e2e/browser.log"
                                )
                    finally:
                        stop_group(web)
                        stop_group(api)
                        cleanup.append("temporary_api_and_next_servers_stopped")
                        for name in ["api.log", "web.log", "build.log"]:
                            path = temporary / name
                            if path.exists():
                                (out / name).write_text(
                                    safe_output(
                                        path.read_text(), pool["credentials"].values()
                                    )
                                )
            # The TemporaryDirectory removes credentials, cookies, generated builds
            # and browser failure context even when a check fails.
        cleanup.append("private_credentials_build_and_browser_artifacts_deleted")
        result.update(
            status="passed",
            api_check_count=len(checks),
            api_checks=checks,
            browser_skipped=api_only,
        )
    finally:
        (out / "result.json").write_text(
            json.dumps(result, ensure_ascii=False, indent=2) + "\n"
        )
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--api-only",
        action="store_true",
        help="Run only real authenticated HTTP integration checks",
    )
    print(
        json.dumps(
            verify(api_only=parser.parse_args().api_only), ensure_ascii=False, indent=2
        )
    )
