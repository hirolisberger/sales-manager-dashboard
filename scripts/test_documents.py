"""Exercise failures which would otherwise pass locally but break a public clone."""

from pathlib import Path

import pytest
from check_documents import check, markdown_parts


def document(tmp_path, text, name="docs/guide.md"):
    path = tmp_path / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    return Path(name)


def codes(result):
    return {e["code"] for e in result["errors"]}


def test_public_relative_link_with_encoded_space_and_fragment(tmp_path):
    guide = document(tmp_path, "[詳細](<../other%20page.md#section>)\n")
    target = document(tmp_path, "# Section\n", "other page.md")
    result = check(tmp_path, [guide, target])
    assert result["status"] == "passed" and result["relative_links"] == 1


def test_ignored_private_file_is_not_a_valid_public_link_even_if_it_exists(tmp_path):
    guide = document(tmp_path, "[運用記録](PROGRESS.md)\n")
    document(tmp_path, "local-only notes", "docs/PROGRESS.md")
    assert "MISSING_PUBLIC_LINK_TARGET" in codes(check(tmp_path, [guide]))


@pytest.mark.parametrize(
    "target", ["../../outside.md", "/absolute.md", "file:///private.md"]
)
def test_nonportable_links_are_rejected_without_disclosing_target(tmp_path, target):
    path = document(tmp_path, f"[link]({target})\n")
    result = check(tmp_path, [path])
    assert "NON_PORTABLE_LINK" in codes(result)
    assert target not in str(result["errors"])


def test_code_examples_are_not_executed_or_interpreted_as_links(tmp_path):
    sentinel = tmp_path / "must-not-exist"
    path = document(tmp_path, f"```sh\ntouch '{sentinel}'\n# [fake](missing.md)\n```\n")
    result = check(tmp_path, [path])
    assert result["status"] == "passed" and result["shell_blocks"] == 1
    assert not sentinel.exists()


def test_invalid_shell_and_unclosed_fence_fail(tmp_path):
    path = document(tmp_path, "```sh\nif then\n```\n\n~~~text\nunclosed\n")
    assert {"INVALID_SHELL_SYNTAX", "UNCLOSED_FENCE"} <= codes(check(tmp_path, [path]))


def test_longer_fence_can_contain_shorter_fence():
    prose, blocks, unclosed = markdown_parts(
        "````text\n```sh\nnot executed\n```\n````\n[real](ok.md)"
    )
    assert not unclosed and blocks[0][0] == "text" and "[real]" in prose


def test_binary_files_are_not_parsed_as_documents(tmp_path):
    (tmp_path / "fixture.bin").write_bytes(b"\xff\xfe\x00")
    assert check(tmp_path, [Path("fixture.bin")])["status"] == "passed"


@pytest.mark.parametrize(
    "name", ["docs/PROGRESS.md", "docs/GITHUB_SETUP.md", ".env", ".env.localstack"]
)
def test_private_files_in_public_candidates_are_rejected(tmp_path, name):
    path = document(tmp_path, "local-only", name)
    assert "PRIVATE_FILE_TRACKED" in codes(check(tmp_path, [path]))


def test_sensitive_contents_are_never_in_diagnostics(tmp_path):
    value = "ghp_" + "a" * 40
    path = document(tmp_path, value)
    result = check(tmp_path, [path])
    assert "POSSIBLE_SECRET" in codes(result) and value not in str(result)


def test_example_emails_are_allowed_and_other_emails_report_only_code(tmp_path):
    path = document(tmp_path, "author@example.com")
    assert check(tmp_path, [path])["status"] == "passed"
    value = "author@" + "private-domain.test"
    document(tmp_path, value)
    result = check(tmp_path, [path])
    assert "NON_EXAMPLE_EMAIL" in codes(result) and value not in str(result)


@pytest.mark.parametrize(
    "name,text", [("bad.json", "{broken}"), ("bad.yaml", "[broken")]
)
def test_invalid_json_and_yaml_are_rejected(tmp_path, name, text):
    path = document(tmp_path, text, name)
    assert "INVALID_DATA_SYNTAX" in codes(check(tmp_path, [path]))


def test_link_to_public_directory_and_image(tmp_path):
    guide = document(tmp_path, "[docs](../docs/) ![image](pixel.bin)\n")
    picture = document(tmp_path, "fixture", "docs/pixel.bin")
    assert check(tmp_path, [guide, picture])["status"] == "passed"


def test_malformed_url_reports_an_error_without_crashing(tmp_path):
    path = document(tmp_path, "[broken](http://[invalid)\n")
    assert "MALFORMED_LINK" in codes(check(tmp_path, [path]))


def test_workflow_run_blocks_get_syntax_checked_without_execution(tmp_path):
    sentinel = tmp_path / "must-not-exist"
    text = (
        "name: Test\njobs:\n  check:\n    steps:\n"
        f"      - run: touch '{sentinel}'\n      - run: if then\n"
    )
    path = document(tmp_path, text, ".github/workflows/ci.yaml")
    result = check(tmp_path, [path])
    assert result["workflow_shell_blocks"] == 2
    assert "INVALID_WORKFLOW_SHELL_SYNTAX" in codes(result)
    assert not sentinel.exists()
