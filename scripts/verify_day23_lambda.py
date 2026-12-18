"""Web transport -> local substitute for Invoke -> Mangum -> real MiniStack."""

import base64
import json
import os
import select
import subprocess
from email.message import Message
from pathlib import Path
from uuid import uuid4

from day20_workflow import verify_api
from mangum import Mangum
from sales_manager_api.app import create_app
from verify_day20_e2e import resources


def exchange(proc, value):
    proc.stdin.write(json.dumps(value) + "\n")
    proc.stdin.flush()
    if not select.select([proc.stdout], [], [], 30)[0]:
        raise TimeoutError("Local bridge timeout")
    reply = proc.stdout.readline()
    if not reply:
        raise RuntimeError("Local bridge stopped")
    return json.loads(reply)


def bridge(proc, invoke):
    def call(
        _base, path, body=None, *, token=None, method=None, version=None, key=None
    ):
        headers = {"accept": "application/json"}
        if token:
            headers["authorization"] = "Bearer " + token
        if version:
            headers["if-match"] = f'"v{version}"'
        if body is not None:
            headers["content-type"] = "application/json"
            headers["idempotency-key"] = key or str(uuid4())
        event = exchange(
            proc,
            {
                "method": method or ("POST" if body is not None else "GET"),
                "headers": headers,
                "path": path,
                "body": json.dumps(body, ensure_ascii=False)
                if body is not None
                else None,
            },
        )
        result = invoke(event, None)
        if path.endswith("/download") and result["statusCode"] == 200:
            assert result["isBase64Encoded"]
        response = exchange(proc, result)
        raw = base64.b64decode(response["bytes"], validate=True)
        metadata = Message()
        for k, v in response["headers"].items():
            metadata[k] = v
        assert metadata["x-request-id"]
        data = (
            json.loads(raw)
            if metadata.get_content_type() == "application/json"
            else raw
        )
        return response["status"], metadata, data

    return call


def verify():
    cleanup = []
    with resources(cleanup) as (settings, pool):
        assert (
            settings.app_env == "test"
            and settings.endpoint_url == "http://127.0.0.1:4566"
        )
        subprocess.run(
            [
                "node",
                "--experimental-strip-types",
                str(Path(__file__).with_name("day23_sessions.mjs")),
            ],
            env={
                "PATH": os.environ["PATH"],
                "AWS_CONFIG_FILE": os.devnull,
                "AWS_SHARED_CREDENTIALS_FILE": os.devnull,
            },
            check=True,
        )
        cleanup.append("temporary_session_table_deleted")
        configured = settings.model_copy(
            update={
                "cognito_pool_id": pool["pool_id"],
                "cognito_client_id": pool["client_id"],
            }
        )
        adapter = Mangum(
            create_app(configured), lifespan="off", text_mime_types=["application/json"]
        )
        with subprocess.Popen(
            [
                "node",
                "--experimental-strip-types",
                str(Path(__file__).with_name("day23_transport.mjs")),
            ],
            env={"PATH": os.environ["PATH"]},
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            encoding="utf-8",
        ) as proc:
            try:
                checks = verify_api(
                    None,
                    {
                        "username": "demo-admin",
                        "password": pool["credentials"]["demo-admin"],
                    },
                    call=bridge(proc, adapter),
                )
            finally:
                proc.stdin.close()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
            if proc.returncode:
                raise RuntimeError("Transport verification failed")
    assert len(checks) == 8 and len(cleanup) == 4
    return {
        "status": "passed",
        "real_aws": False,
        "shared_session_create_read_delete": True,
        "real_ministack": True,
        "invoke": "local pipe",
        "check_count": len(checks),
        "cleanup": cleanup,
    }


if __name__ == "__main__":
    print(json.dumps(verify(), indent=2))
