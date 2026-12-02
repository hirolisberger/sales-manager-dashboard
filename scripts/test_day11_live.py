"""Regressions for verification alongside an already running Next.js dev server."""

from http.client import RemoteDisconnected
from unittest.mock import Mock, patch
from urllib.error import URLError

import pytest
import verify_day11_live as live


@pytest.mark.parametrize(
    "error",
    [
        RemoteDisconnected("peer closed before response"),
        ConnectionResetError("connection reset"),
        URLError("not ready"),
        TimeoutError("not ready"),
    ],
)
def test_startup_retries_transient_connections(error):
    process = Mock()
    process.poll.return_value = None
    with (
        patch.object(live, "request", side_effect=[error, (200, "ready")]) as get,
        patch.object(live.time, "sleep"),
    ):
        live.wait_server(process, "http://127.0.0.1:12345")
    assert get.call_count == 2


def test_startup_reports_child_exit_instead_of_remote_disconnect():
    process = Mock()
    process.poll.side_effect = [None, 1]
    with (
        patch.object(live, "request", side_effect=RemoteDisconnected),
        patch.object(live.time, "sleep"),
        pytest.raises(RuntimeError, match="server exited.*day11-live"),
    ):
        live.wait_server(process, "http://127.0.0.1:12345")


def test_startup_timeout_is_bounded():
    process = Mock()
    process.poll.return_value = None
    with (
        patch.object(live, "request", side_effect=URLError("not ready")),
        pytest.raises(RuntimeError, match="startup timed out.*day11-live"),
    ):
        live.wait_server(process, "http://127.0.0.1:12345", timeout=0.01)


def test_development_workspace_isolates_source_config_and_secrets(
    tmp_path, monkeypatch
):
    source = tmp_path / "apps/web"
    (source / "src").mkdir(parents=True)
    (source / "node_modules").mkdir()
    for name in ["package.json", "package-lock.json", "tsconfig.json"]:
        (source / name).write_text("{}")
    (source / "src/page.tsx").write_text("sample source")
    (source / "next.config.ts").write_text("export default { poweredByHeader: false };")
    (source / ".env.local").write_text("PRIVATE_LOCAL_SETTING=never-copy")
    (source / ".next/dev").mkdir(parents=True)
    lock = source / ".next/dev/lock"
    lock.write_text("existing manual server")
    snapshot = {p: p.read_bytes() for p in source.rglob("*") if p.is_file()}
    monkeypatch.setattr(live, "ROOT", tmp_path)
    workspace = tmp_path / ".cache/verification"
    workspace.mkdir(parents=True)
    live.prepare_development_workspace(workspace)
    assert (workspace / "src/page.tsx").read_text() == "sample source"
    assert (workspace / "source.config.ts").read_bytes() == (
        source / "next.config.ts"
    ).read_bytes()
    assert (workspace / "node_modules").is_symlink()
    assert (workspace / "node_modules").resolve() == (source / "node_modules").resolve()
    assert not (workspace / ".env.local").exists()
    assert not (workspace / ".next").exists()
    (workspace / "tsconfig.json").write_text("generated only in test workspace")
    assert all(p.read_bytes() == content for p, content in snapshot.items())
