"""Operator-run checks for the private Day 23 stack. No SDK or stored credentials."""

import argparse
import base64
import json
import os
import re
import subprocess
import tempfile
from pathlib import Path

STACK = "sales-manager-dev"
REGION = "ap-northeast-1"
RESPONSE_ERRORS = (OSError, KeyError, ValueError, TypeError, AttributeError, IndexError)


def aws(service, operation, *args, query=None, input_bytes=None, pass_fds=()):
    result = subprocess.run(
        [
            "aws",
            service,
            operation,
            *args,
            "--region",
            REGION,
            "--no-cli-pager",
            "--output",
            "json",
            *(["--query", query] if query else []),
        ],
        capture_output=True,
        env={**os.environ, "AWS_MAX_ATTEMPTS": "1"},
        input=input_bytes,
        pass_fds=pass_fds,
    )
    if result.returncode:
        # Keep CLI diagnostics, ARNs and request data off the shared terminal.
        match = re.search(rb"An error occurred \(([A-Za-z0-9.]+)\)", result.stderr)
        if match:
            reason = match[1].decode()
        else:
            detail = {252: "引数または入力形式", 253: "設定または認証情報"}
            reason = f"AWS CLI error (exit {result.returncode})"
            if result.returncode in detail:
                reason += " " + detail[result.returncode] + "を確認してください。"
        raise SystemExit(f"{service} {operation}: {reason}")
    return json.loads(result.stdout) if result.stdout.strip() else None


def check_deployment():
    account = os.getenv("DAY23_ACCOUNT", "")
    if (
        not re.fullmatch(r"[0-9]{12}", account)
        or not os.getenv("AWS_PROFILE")
        or os.getenv("AWS_REGION") != REGION
        or os.getenv("AWS_IGNORE_CONFIGURED_ENDPOINT_URLS") != "true"
    ):
        raise SystemExit("手順1の環境設定と対象アカウントを確認してください。")
    info = aws(
        "cloudformation",
        "describe-stacks",
        "--stack-name",
        STACK,
        query="Stacks[0].{state:StackStatus,params:Parameters,outputs:Outputs}",
    )
    params = {p["ParameterKey"]: p["ParameterValue"] for p in info["params"]}
    outputs = {o["OutputKey"]: o["OutputValue"] for o in info["outputs"]}
    if (
        info["state"] != "UPDATE_COMPLETE"
        or params["Phase"] != "private"
        or "WebOrigin" in outputs
    ):
        raise SystemExit("非公開の更新完了を確認できません。")
    for key in ("Api", "Web"):
        name = f"{STACK}-{key.lower()}"
        repo = outputs[key + "Repository"]
        digest = params[key + "Digest"]
        if not repo.startswith(f"{account}.dkr.ecr.{REGION}.amazonaws.com/") or not (
            re.fullmatch(r"sha256:[a-f0-9]{64}", digest)
        ):
            raise SystemExit(f"{key} の送信先またはダイジェストが想定外です。")
        fn = aws(
            "lambda",
            "get-function",
            "--function-name",
            name,
            query="[Configuration.State,Configuration.LastUpdateStatus,"
            "Code.ResolvedImageUri,Configuration.Role]",
        )
        if fn[:2] != ["Active", "Successful"]:
            raise SystemExit(f"{key} の状態が Active / Successful ではありません。")
        if fn[2] != f"{repo}@{digest}" or not fn[3].startswith(
            f"arn:aws:iam::{account}:role/{STACK}/{STACK}-{key}Role-"
        ):
            raise SystemExit(f"{key} のイメージまたは実行ロールが想定外です。")
        urls = aws(
            "lambda",
            "list-function-url-configs",
            "--function-name",
            name,
            query="length(FunctionUrlConfigs)",
        )
        if urls != 0:
            raise SystemExit(f"{key} に関数URLがあります。公開範囲を確認してください。")
        print(f"{key} / Active / Successful / イメージ・ロール確認 / 関数URLなし")
    return outputs


def event(path):
    # HTTP API payload 2.0, with no credentials, cookies or business data.
    return {
        "version": "2.0",
        "routeKey": "$default",
        "rawPath": path,
        "rawQueryString": "",
        "headers": {"host": "disabled.invalid"},
        "requestContext": {
            "accountId": "demo",
            "apiId": "demo",
            "domainName": "disabled.invalid",
            "domainPrefix": "disabled",
            "requestId": "day23",
            "stage": "$default",
            "routeKey": "$default",
            "time": "01/Jan/2026:00:00:00 +0000",
            "timeEpoch": 1767225600000,
            "http": {
                "method": "GET",
                "path": path,
                "protocol": "HTTP/1.1",
                "sourceIp": "127.0.0.1",
                "userAgent": "day23",
            },
        },
        "isBase64Encoded": False,
    }


def probe(target, path, expected, output):
    label = f"{target} GET {path}"
    metadata = aws(
        "lambda",
        "invoke",
        "--function-name",
        f"{STACK}-{target}",
        "--invocation-type",
        "RequestResponse",
        "--cli-binary-format",
        "raw-in-base64-out",
        "--payload",
        json.dumps(event(path)),
        str(output),
        query="[StatusCode,FunctionError]",
    )
    if metadata != [200, None]:
        raise SystemExit(f"{label} Lambda呼び出し失敗（FunctionError等）")
    response = json.loads(output.read_bytes())
    status = response["statusCode"]
    if type(status) is not int or not 100 <= status <= 599:
        raise SystemExit(f"{label} 応答形式が不正です。")
    if status != expected:
        raise SystemExit(f"{label} {status}（期待値 {expected}）")
    body = response["body"]
    if response.get("isBase64Encoded"):
        body = base64.b64decode(body, validate=True).decode()
    if path == "/health":
        valid = json.loads(body)["status"] == "ok"
    elif path == "/products":
        valid = json.loads(body)["error"]["code"] == "UNAUTHENTICATED"
    else:
        valid = "管理者ログイン" in body
    if not valid:
        raise SystemExit(f"{label} 応答内容が想定外です。")
    print(f"{label} {status} OK")


def check(invoke):
    check_deployment()
    if invoke:
        Path(".cache").mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=".cache") as tmp:
            probe("api", "/health", 200, Path(tmp) / "health")
            probe("api", "/products", 401, Path(tmp) / "products")
            probe("web", "/login", 200, Path(tmp) / "login")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--invoke", action="store_true", help="Run three real Lambda invocations"
    )
    try:
        check(parser.parse_args().invoke)
    except RESPONSE_ERRORS:
        raise SystemExit("CLI・一時ファイル・応答形式を確認してください。") from None
