"""Exercise the operator script with local CLI responses only."""

import json
import os
import secrets
from subprocess import CompletedProcess
from types import SimpleNamespace

import day23_cognito as setup
import jmespath
import pytest
from botocore.session import get_session
from botocore.validate import validate_parameters

POOL = "ap-northeast-1_test"
NAME = "demo-check"
GROUP = "sales-demo-admins"


@pytest.fixture(scope="module")
def model():
    return get_session().get_service_model("cognito-idp")


@pytest.fixture
def cli(monkeypatch, model):
    data = SimpleNamespace(
        calls=[],
        history=False,
        failure=None,
        exit_code=None,
        password_fd=None,
        password=secrets.token_urlsafe(24) + "Ab7!",
        responses={
            "get-group": {"Group": {"GroupName": GROUP}},
            "list-users": {"Users": []},
            "admin-create-user": {
                "User": {"Username": NAME, "UserStatus": "FORCE_CHANGE_PASSWORD"}
            },
            "admin-get-user": {"Enabled": True, "UserStatus": "CONFIRMED"},
            "admin-list-groups-for-user": {"Groups": [{"GroupName": GROUP}]},
        },
    )

    def fake(cmd, *, capture_output, env=None, input=None, pass_fds=()):
        assert capture_output and data.password not in str(cmd)
        assert data.password not in str(env)
        if cmd[1] == "configure":
            assert cmd[2:] == ["get", "cli_history", "--profile", "test"]
            if data.history:
                return CompletedProcess(cmd, 0, b"enabled\n", b"")
            return CompletedProcess(cmd, 1, b"", b"")
        assert cmd[1] == "cognito-idp" and env["AWS_MAX_ATTEMPTS"] == "1"
        op = cmd[2]
        data.calls.append(op)
        assert "--cli-input-json" not in cmd and NAME not in str(cmd)
        params = cmd[3 : cmd.index("--region")]
        expected = ["--user-pool-id", POOL]
        payload = {"UserPoolId": POOL}
        if op.startswith("admin-"):
            expected += ["--username", "file:///dev/stdin"]
            assert input == NAME.encode()
            payload["Username"] = input.decode()
        else:
            assert input is None
        if op in ("get-group", "admin-add-user-to-group"):
            expected += ["--group-name", GROUP]
            payload["GroupName"] = GROUP
        if op == "admin-create-user":
            expected += ["--message-action", "SUPPRESS"]
            payload["MessageAction"] = "SUPPRESS"
        if op == "admin-set-user-password":
            (data.password_fd,) = pass_fds
            expected += [
                "--password",
                f"file:///dev/fd/{data.password_fd}",
                "--permanent",
            ]
            assert os.read(data.password_fd, 257) == data.password.encode()
            payload.update(Password=data.password, Permanent=True)
        else:
            assert not pass_fds
        assert params == expected
        operation = "".join(part.title() for part in op.split("-"))
        validate_parameters(payload, model.operation_model(operation).input_shape)
        if data.exit_code:
            return CompletedProcess(cmd, data.exit_code, b"", data.password.encode())
        if op == data.failure:
            msg = f"An error occurred (TestException) {data.password}"
            return CompletedProcess(cmd, 1, b"", msg.encode())
        if op not in data.responses:
            assert op in ("admin-set-user-password", "admin-add-user-to-group")
            return CompletedProcess(cmd, 0, b"", b"")
        output = jmespath.search(cmd[cmd.index("--query") + 1], data.responses[op])
        return CompletedProcess(cmd, 0, json.dumps(output).encode(), b"")

    monkeypatch.setenv("AWS_PROFILE", "test")
    monkeypatch.setattr(setup, "check_deployment", lambda: {"UserPoolId": POOL})
    monkeypatch.setattr(setup.subprocess, "run", fake)
    monkeypatch.setattr(setup.sys.stdin, "isatty", lambda: True)
    monkeypatch.setattr("builtins.input", lambda _: NAME)
    monkeypatch.setattr(setup.getpass, "getpass", lambda _: data.password)
    return data


def test_create(cli, capsys):
    setup.run("create")
    assert cli.calls == [
        "get-group",
        "list-users",
        "admin-create-user",
        "admin-set-user-password",
        "admin-get-user",
        "admin-add-user-to-group",
        "admin-list-groups-for-user",
    ]
    output = capsys.readouterr()
    assert f"CONFIRMED / Enabled / {GROUP} OK" in output.out
    assert cli.password not in str(output) and NAME not in str(output)


@pytest.mark.parametrize("code", [252, 253, 255])
def test_group_cli_error_is_sanitized_before_prompt(cli, monkeypatch, code):
    cli.exit_code = code
    monkeypatch.setattr("builtins.input", lambda _: pytest.fail("unexpected prompt"))
    with pytest.raises(
        SystemExit, match=f"get-group: AWS CLI error .*exit {code}"
    ) as exc:
        setup.run("create")
    assert cli.calls == ["get-group"]
    assert cli.password not in str(exc.value)


def test_password_pipe_closes_on_failure(cli):
    cli.failure = "admin-set-user-password"
    cli.password = "A1a!" + "x" * 252
    with pytest.raises(SystemExit, match="TestException"):
        setup.run("create")
    with pytest.raises(OSError):
        os.fstat(cli.password_fd)


@pytest.mark.parametrize("mode", ["check", "verify"])
def test_read_only(cli, monkeypatch, mode):
    cli.responses["list-users"]["Users"].append({"Username": NAME})
    monkeypatch.setattr(
        setup.getpass, "getpass", lambda _: pytest.fail("unexpected prompt")
    )
    setup.run(mode)
    expected = ["get-group", "list-users"]
    if mode == "verify":
        expected += ["admin-get-user", "admin-list-groups-for-user"]
    assert cli.calls == expected


@pytest.mark.parametrize(
    "reason", ["region", "role", "existing", "history", "tty", "weak", "mismatch"]
)
def test_block_before_creation(cli, monkeypatch, reason):
    if reason == "region":
        monkeypatch.setattr(
            setup, "check_deployment", lambda: {"UserPoolId": "us-east-1_test"}
        )
    elif reason == "role":
        cli.responses["get-group"]["Group"]["RoleArn"] = "unexpected"
    elif reason == "existing":
        cli.responses["list-users"]["Users"].append({"Username": NAME})
    elif reason == "history":
        cli.history = True
    elif reason == "tty":
        monkeypatch.setattr(setup.sys.stdin, "isatty", lambda: False)
    elif reason == "weak":
        monkeypatch.setattr(setup.getpass, "getpass", lambda _: "abc")
    else:
        inputs = iter([cli.password, "mismatch"])
        monkeypatch.setattr(setup.getpass, "getpass", lambda _: next(inputs))
    with pytest.raises(SystemExit):
        setup.run("create")
    assert set(cli.calls) <= {"get-group", "list-users"}


@pytest.mark.parametrize(
    "op", ["admin-create-user", "admin-set-user-password", "admin-add-user-to-group"]
)
def test_failed_write_stops_without_retry_or_disclosing_input(cli, capsys, op):
    cli.failure = op
    with pytest.raises(SystemExit, match="TestException") as exc:
        setup.run("create")
    assert cli.calls[-1] == op and cli.calls.count(op) == 1
    assert cli.password not in str(exc.value) + str(capsys.readouterr())


def test_unconfirmed_user_does_not_get_access(cli):
    cli.responses["admin-get-user"]["UserStatus"] = "FORCE_CHANGE_PASSWORD"
    with pytest.raises(SystemExit, match="CONFIRMED"):
        setup.run("create")
    assert cli.calls[-1] == "admin-get-user"


def test_wrong_group_is_not_success(cli):
    cli.responses["admin-list-groups-for-user"]["Groups"] = []
    with pytest.raises(SystemExit, match="所属グループ"):
        setup.run("verify")
