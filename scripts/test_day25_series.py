"""Check the reader index in CI, including shallow checkouts with no tags."""

import subprocess

import pytest
import verify_day25_series as series


@pytest.fixture
def catalog(tmp_path):
    articles = tmp_path / "qiita"
    articles.mkdir()
    (tmp_path / "docs").mkdir()
    rows = []
    for day in series.DAYS:
        path = articles / f"day{day:02}-example.md"
        path.write_text(
            f"# 【Day {day:02}】例\n\n2026年12月{day}日\n\n## はじめに\n"
            "```text\n[ignored](relative.md)\n```\n"
        )
        rows.append(series.index_row(day, path.name, "例"))
    (tmp_path / "docs/SERIES.md").write_text("\n".join(rows))
    return tmp_path


def test_calendar_and_index_in_checkout():
    assert series.check_series(series.ROOT)["articles"] == 25


def test_preparation_is_separate_and_only_prose_links_count(catalog):
    (catalog / "qiita/day00-preparation.md").write_text("準備中")
    path = catalog / "qiita/day03-example.md"
    path.write_text(path.read_text() + "[手順](../docs/SERIES.md)\n")
    assert series.check_series(catalog)["relative_links_to_review"] == {"day03": 1}


@pytest.mark.parametrize(
    "old,new",
    [
        ("Day 14", "Day 15"),
        ("12月14日", "12月15日"),
        ("】例", "】変更"),
        ("```text", "````text"),
    ],
)
def test_mismatch_stops_verification(catalog, old, new):
    path = catalog / "qiita/day14-example.md"
    path.write_text(path.read_text().replace(old, new))
    with pytest.raises(ValueError, match="day14"):
        series.check_series(catalog)


def test_duplicate_is_not_a_substitute_for_missing_day(catalog):
    (catalog / "qiita/day24-example.md").rename(catalog / "qiita/day25-other.md")
    with pytest.raises(ValueError, match="day24"):
        series.check_series(catalog)


def test_missing_blob_cannot_be_resolved_against_latest(catalog, monkeypatch):
    def files(command, **kwargs):
        if command[1] == "ls-files":
            return "qiita/day25-example.md\0docs/only-new.md\0"
        name = command[-1].split("/")[-1]
        day = 1 if name == series.DAY_ONE else int(name[3:])
        return f"qiita/day{day:02}-example.md\0"

    monkeypatch.setattr(subprocess, "check_output", files)
    monkeypatch.setattr(
        subprocess, "run", lambda *a, **kw: subprocess.CompletedProcess(a, 1)
    )
    index = catalog / "docs/SERIES.md"
    index.write_text(
        index.read_text() + f"\n[latest]({series.REPO}/blob/day25/docs/only-new.md)"
    )
    assert series.check_git_links(catalog) == {
        "snapshot_links": 26,
        "day25_uses_index": True,
    }
    index.write_text(index.read_text().replace("blob/day25", "blob/day24"))
    with pytest.raises(ValueError, match="invalid snapshot link"):
        series.check_git_links(catalog)
