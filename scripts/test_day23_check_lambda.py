"""Run the operator checks against CLI fixtures and an offline API adapter."""

import base64
import json
import os
from pathlib import Path
from subprocess import CompletedProcess
from unittest.mock import patch

import day23_check_lambda as checks
import jmespath
import pytest
from mangum import Mangum
from sales_manager_api.app import create_app
from sales_manager_api.settings import Settings

ACCOUNT = "1" * 12
STACK = checks.STACK
IMAGE = "sha256:" + "a" * 64


@pytest.fixture
def cli(monkeypatch, tmp_path):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("DAY23_ACCOUNT", ACCOUNT)
    monkeypatch.setenv("AWS_IGNORE_CONFIGURED_ENDPOINT_URLS", "true")
    monkeypatch.setenv("AWS_PROFILE", "test")
    monkeypatch.setenv("AWS_REGION", checks.REGION)
    # The API fixture must not inherit any deployment or developer settings.
    with patch.dict(os.environ, {}, clear=True):
        api = Mangum(create_app(Settings(APP_ENV="test")), lifespan="off")
    repos = {
        key: f"{ACCOUNT}.dkr.ecr.{checks.REGION}.amazonaws.com/{key.lower()}"
        for key in ("Api", "Web")
    }
    stack = {
        "StackStatus": "UPDATE_COMPLETE",
        "Parameters": [
            {"ParameterKey": key, "ParameterValue": value}
            for key, value in (
                ("Phase", "private"),
                ("ApiDigest", IMAGE),
                ("WebDigest", IMAGE),
            )
        ],
        "Outputs": [
            {"OutputKey": key + "Repository", "OutputValue": uri}
            for key, uri in repos.items()
        ],
    }
    calls = []
    fixture = {"error": "", "calls": calls}

    def run(cmd, *, capture_output, env, input, pass_fds):
        assert input is None and not pass_fds
        assert cmd[0] == "aws" and capture_output and env["AWS_MAX_ATTEMPTS"] == "1"
        assert cmd[cmd.index("--region") + 1] == checks.REGION
        error = fixture["error"]
        if cmd[1:3] == ["cloudformation", "describe-stacks"]:
            if error == "access":
                return CompletedProcess(
                    cmd, 1, b"", b"An error occurred (AccessDenied) private-arn"
                )
            if error == "public":
                stack["Parameters"][0]["ParameterValue"] = "public"
            if error == "origin":
                stack["Outputs"].append(
                    {"OutputKey": "WebOrigin", "OutputValue": "hidden"}
                )
            response = {"Stacks": [stack]}
        else:
            assert cmd[1] == "lambda"
            target = cmd[cmd.index("--function-name") + 1]
            key = {STACK + "-api": "Api", STACK + "-web": "Web"}[target]
            if cmd[2] == "get-function":
                response = {
                    "Configuration": {
                        "State": "Pending" if error == "pending" else "Active",
                        "LastUpdateStatus": "Successful",
                        "Role": f"arn:aws:iam::{ACCOUNT}:role/{STACK}/"
                        f"{STACK}-{key}Role-test",
                    },
                    "Code": {"ResolvedImageUri": repos[key] + "@" + IMAGE},
                }
                if error == "image":
                    response["Code"]["ResolvedImageUri"] += "wrong"
                if error == "role":
                    response["Configuration"]["Role"] = "unexpected"
            elif cmd[2] == "list-function-url-configs":
                response = {"FunctionUrlConfigs": [{}] if error == "url" else []}
            else:
                assert cmd[2] == "invoke"
                index = cmd.index("--payload")
                event = json.loads(cmd[index + 1])
                path = event["rawPath"]
                assert event["requestContext"]["http"]["method"] == "GET"
                assert event["headers"] == {"host": "disabled.invalid"}
                calls.append((key, path))
                if key == "Api":
                    data = api(event, None)
                else:
                    html = "管理者ログイン" if error != "html" else "unexpected"
                    data = dict(
                        statusCode=200,
                        body=base64.b64encode(html.encode()).decode(),
                        isBase64Encoded=True,
                    )
                if error == "unprotected" and path == "/products":
                    data["statusCode"] = 200
                Path(cmd[index + 2]).write_text(json.dumps(data))
                response = {"StatusCode": 200}
                if error == "function":
                    response["FunctionError"] = "Unhandled"
        value = jmespath.search(cmd[cmd.index("--query") + 1], response)
        return CompletedProcess(cmd, 0, json.dumps(value).encode(), b"")

    monkeypatch.setattr(checks.subprocess, "run", run)
    return fixture


@pytest.mark.parametrize("invoke", [False, True])
def test_operator_checks(cli, invoke, capsys):
    checks.check(invoke)
    expected = [("Api", "/health"), ("Api", "/products"), ("Web", "/login")]
    assert cli["calls"] == (expected if invoke else [])
    output = capsys.readouterr().out
    assert output.count("Active / Successful") == 2
    assert ("GET /products 401 OK" in output) == invoke
    assert ACCOUNT not in output and IMAGE not in output and "arn:" not in output
    assert not list(Path(".cache").glob("*"))


@pytest.mark.parametrize(
    ("error", "count"),
    [
        ("access", 0),
        ("public", 0),
        ("origin", 0),
        ("pending", 0),
        ("role", 0),
        ("image", 0),
        ("url", 0),
        ("function", 1),
        ("unprotected", 2),
        ("html", 3),
    ],
)
def test_stop_operator_checks(cli, error, count):
    cli["error"] = error
    with pytest.raises(SystemExit) as failure:
        checks.check(True)
    assert "private-arn" not in str(failure.value)
    assert len(cli["calls"]) == count
    assert not list(Path(".cache").glob("*"))
