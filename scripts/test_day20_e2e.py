"""Guardrails for disposable E2E data, environment isolation and redaction."""

import signal
import subprocess
from pathlib import Path
from unittest.mock import Mock, call, patch

import pytest
import verify_day20_e2e as runner
from botocore.exceptions import ClientError
from sales_manager_api.settings import Settings


def test_child_environment_ignores_real_credentials_endpoints_and_user_store():
    settings = Settings(
        APP_ENV="test",
        DYNAMODB_TABLE="sales-manager-test-day20-unit",
        S3_EXPORT_BUCKET="sales-manager-test-day20-unit",
        AWS_ENDPOINT_URL="http://127.0.0.1:4566",
    )
    result = runner.child_environment(
        {
            "PATH": "local-tools",
            "AWS_PROFILE": "personal",
            "AWS_ACCESS_KEY_ID": "dummy",
            "AWS_ENDPOINT_URL_DYNAMODB": "https://example.invalid",
            "STORE_ID": "other",
            "COGNITO_POOL_ID": "other",
            "DAY20_WEB_URL": "https://example.invalid",
            "PLAYWRIGHT_TEST_BASE_URL": "https://example.invalid",
            "NODE_OPTIONS": "--inspect",
        },
        settings,
        {"pool_id": "local-pool", "client_id": "local-client"},
    )
    assert result["PATH"] == "local-tools"
    assert result["STORE_ID"] == "demo"
    assert result["AWS_ENDPOINT_URL"] == "http://127.0.0.1:4566"
    assert result["COGNITO_POOL_ID"] == "local-pool"
    assert (
        not {
            "AWS_PROFILE",
            "AWS_ACCESS_KEY_ID",
            "AWS_ENDPOINT_URL_DYNAMODB",
            "NODE_OPTIONS",
            "DAY20_WEB_URL",
            "PLAYWRIGHT_TEST_BASE_URL",
        }
        & result.keys()
    )


def test_redaction_removes_password_jwt_and_session_cookie():
    value = runner.safe_output(
        "dummy-secret eyJheader.payload.signature sales_session=opaque-id; ordinary",
        ["dummy-secret"],
    )
    assert value == "[REDACTED] [JWT REDACTED] sales_session=[REDACTED]; ordinary"


@pytest.fixture
def local_sdks():
    db, s3, cognito = Mock(), Mock(), Mock()
    s3.get_paginator.return_value.paginate.return_value = [
        {"Contents": [{"Key": "one.csv"}]},
        {"Contents": [{"Key": "two.csv"}]},
    ]
    with (
        patch.object(runner, "dynamodb_client", return_value=db),
        patch.object(runner, "s3_client", return_value=s3),
        patch.object(runner, "cognito_client", return_value=cognito),
        patch.object(runner, "ensure_table", return_value=True),
        patch.object(runner, "create_pool", return_value={"pool_id": "local-pool"}),
    ):
        yield db, s3, cognito


def assert_deleted(sdks):
    db, s3, cognito = sdks
    cognito.delete_user_pool.assert_called_once_with(UserPoolId="local-pool")
    assert s3.delete_object.call_count == 2
    s3.delete_bucket.assert_called_once()
    db.delete_table.assert_called_once()
    for sdk in sdks:
        sdk.close.assert_called_once()


def test_success_removes_only_generated_resources_across_s3_pages(local_sdks):
    cleanup = []
    with runner.resources(cleanup) as (settings, _):
        assert settings.dynamodb_table.startswith("sales-manager-test-day20-")
        assert settings.dynamodb_table == settings.s3_export_bucket
        assert settings.endpoint_url == "http://127.0.0.1:4566"
    assert_deleted(local_sdks)
    assert len(cleanup) == 3
    assert (
        local_sdks[0].delete_table.call_args.kwargs["TableName"]
        == settings.dynamodb_table
    )
    assert (
        local_sdks[1].delete_bucket.call_args.kwargs["Bucket"]
        == settings.s3_export_bucket
    )


def test_test_failure_still_removes_all_created_resources(local_sdks):
    with pytest.raises(AssertionError, match="failed check"), runner.resources([]):
        raise AssertionError("failed check")
    assert_deleted(local_sdks)


def test_one_cleanup_error_does_not_skip_other_resources(local_sdks):
    local_sdks[2].delete_user_pool.side_effect = ClientError(
        {"Error": {"Code": "InternalError", "Message": "local failure"}},
        "DeleteUserPool",
    )
    with pytest.raises(ExceptionGroup, match="cleanup failed"), runner.resources([]):
        pass
    assert_deleted(local_sdks)


def test_existing_table_is_never_deleted(local_sdks):
    with (
        patch.object(runner, "ensure_table", return_value=False),
        pytest.raises(AssertionError, match="existing"),
        runner.resources([]),
    ):
        pass
    local_sdks[0].delete_table.assert_not_called()
    local_sdks[1].create_bucket.assert_not_called()
    local_sdks[1].delete_bucket.assert_not_called()
    local_sdks[2].delete_user_pool.assert_not_called()


def test_pool_setup_failure_still_removes_bucket_and_table(local_sdks):
    with (
        patch.object(runner, "create_pool", side_effect=RuntimeError("pool setup")),
        pytest.raises(RuntimeError, match="pool setup"),
        runner.resources([]),
    ):
        pass
    local_sdks[1].delete_bucket.assert_called_once()
    local_sdks[0].delete_table.assert_called_once()
    local_sdks[2].delete_user_pool.assert_not_called()


def test_successful_command_still_stops_its_remaining_child_processes():
    process = Mock(pid=12345, returncode=0)
    process.communicate.return_value = ("safe output", None)
    with (
        patch.object(runner.subprocess, "Popen", return_value=process) as spawn,
        patch.object(runner.os, "killpg") as kill,
    ):
        result = runner.run_child(
            ["node", "local-check"],
            cwd="local",
            env={},
            timeout=1,
            stdout=subprocess.PIPE,
        )
    assert result.returncode == 0 and result.stdout == "safe output"
    assert spawn.call_args.kwargs["start_new_session"] is True
    assert kill.call_args_list == [
        call(12345, signal.SIGTERM),
        call(12345, signal.SIGKILL),
    ]


def test_command_timeout_also_stops_only_its_own_process_group():
    process = Mock(pid=12345)
    process.communicate.side_effect = subprocess.TimeoutExpired("local-check", 1)
    with (
        patch.object(runner.subprocess, "Popen", return_value=process),
        patch.object(runner.os, "killpg") as kill,
        pytest.raises(subprocess.TimeoutExpired),
    ):
        runner.run_child(
            ["node", "local-check"],
            cwd="local",
            env={},
            timeout=1,
            stdout=subprocess.PIPE,
        )
    assert kill.call_args_list == [
        call(12345, signal.SIGTERM),
        call(12345, signal.SIGKILL),
    ]


def test_linux_browser_tmp_is_short_private_and_removed_on_failure(monkeypatch):
    monkeypatch.setattr(runner.sys, "platform", "linux")
    long_tmp = "/workspace/" + "nested/" * 20
    env = {"TMPDIR": long_tmp, "DAY20_WEB_URL": "http://127.0.0.1:3000"}
    with pytest.raises(RuntimeError, match="browser failed"):
        with runner.browser_environment(env) as child:
            directory = Path(child["TMPDIR"])
            socket = directory / ".com.google.Chrome.XXXXXX" / "SingletonSocket"
            assert len(bytes(socket)) < 108
            assert directory.stat().st_mode & 0o777 == 0o700
            assert child["DAY20_WEB_URL"] == env["DAY20_WEB_URL"]
            assert env["TMPDIR"] == long_tmp
            (directory / "marker").touch()
            raise RuntimeError("browser failed")
    assert not directory.exists()


def test_macos_keeps_existing_isolated_tmpdir(monkeypatch):
    monkeypatch.setattr(runner.sys, "platform", "darwin")
    env = {"TMPDIR": "isolated/runtime-tmp"}
    with runner.browser_environment(env) as child:
        assert child == env
