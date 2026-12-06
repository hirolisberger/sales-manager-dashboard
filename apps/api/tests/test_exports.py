import csv
import hashlib
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from io import BytesIO, StringIO
from unittest.mock import patch
from uuid import uuid4

import pytest
from botocore.exceptions import ClientError
from fastapi.testclient import TestClient
from sales_manager_api.app import create_app
from sales_manager_api.csv_exports import COLUMNS, safe_text
from sales_manager_api.export_models import ExportRequest
from sales_manager_api.export_routes import export_service
from sales_manager_api.export_storage import CSV_TYPE, ExportStorage
from sales_manager_api.exports import ExportService
from sales_manager_api.repository import StorageConflict, StorageError
from sales_manager_api.settings import Settings
from test_products_api import MemoryRepository
from test_reports import insert
from test_sale_queries import COFFEE, TEA, ReadMemoryRepository

BODY = {"start_date": "2026-10-30", "end_date": "2026-11-02"}


class ExportRepo(ReadMemoryRepository):
    def __init__(self, store="demo"):
        super().__init__(store)
        self.before_transaction = None

    def transact(self, writes):
        return MemoryRepository.transact(self, writes)


class S3Memory:
    def __init__(self):
        self.objects, self.reads, self.puts, self.streams = {}, [], [], []

    def put_object(self, **args):
        self.puts.append(deepcopy(args))
        self.objects[(args["Bucket"], args["Key"])] = deepcopy(args)
        return {}

    def get_object(self, **args):
        self.reads.append(args)
        saved = self.objects[(args["Bucket"], args["Key"])]
        stream = BytesIO(saved["Body"])
        self.streams.append(stream)
        return {
            "Body": stream,
            "ContentLength": len(saved["Body"]),
            "ContentType": saved["ContentType"],
        }

    def delete_object(self, **args):
        self.objects.pop((args["Bucket"], args["Key"]), None)


@pytest.fixture
def exports_api():
    repo, s3 = ExportRepo(), S3Memory()
    clock = [datetime(2026, 11, 2, tzinfo=UTC)]
    storage = ExportStorage(s3, "sales-manager-test-unit")
    service = ExportService(repo, storage, clock=lambda: clock[0])
    app = create_app(Settings(APP_ENV="test"))
    app.dependency_overrides[export_service] = lambda: service
    with TestClient(app) as client:
        yield client, repo, s3, service, clock


def create(client, body=None, key=None):
    return client.post(
        "/exports/sales",
        json=BODY if body is None else body,
        headers={"Idempotency-Key": key or str(uuid4())},
    )


def download(client, job):
    response = client.get(job["download_url"])
    assert response.status_code == 200
    assert response.headers["content-type"] == CSV_TYPE
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["x-content-type-options"] == "nosniff"
    assert (
        response.headers["content-disposition"]
        == f'attachment; filename="{job["filename"]}"'
    )
    assert hashlib.sha256(response.content).hexdigest() == job["sha256"]
    assert response.content.startswith(b"\xef\xbb\xbf")
    return list(
        csv.DictReader(StringIO(response.content.decode("utf-8-sig"), newline=""))
    )


def fixture(repo):
    insert(repo, 1, "2026-10-30", [(COFFEE, 550, 1), (TEA, 330, 1)], version=2)
    insert(repo, 2, "2026-10-31", [(TEA, 330, 2)], status="cancelled", version=2)
    insert(repo, 3, "2026-11-01", [(COFFEE, 550, 1)])
    insert(repo, 4, "2026-11-02", [(COFFEE, 0, 1)])
    insert(repo, 5, "2026-10-29")
    insert(repo, 6, "2026-11-03")


def test_csv_totals_snapshots_versions_boundaries_and_yaml(
    exports_api, contract_validator
):
    client, repo, s3, service, _ = exports_api
    fixture(repo)
    r = create(client)
    assert r.status_code == 201
    job = r.json()
    contract_validator("ExportJob", job)
    assert r.headers["idempotency-replayed"] == "false"
    assert r.headers["cache-control"] == "no-store"
    assert (
        job["amount_yen"],
        job["sale_count"],
        job["quantity"],
        job["row_count"],
    ) == (1430, 3, 4, 4)
    rows = download(client, job)
    assert tuple(rows[0]) == COLUMNS
    assert len(rows) == 4 and sum(int(x["line_amount_yen"]) for x in rows) == 1430
    assert rows[0]["sale_version"] == "2" and rows[0]["product_name"] == "保存時の名称"
    assert [r["sale_date"] for r in rows] == [
        "2026-10-30",
        "2026-10-30",
        "2026-11-01",
        "2026-11-02",
    ]
    assert "total_amount_yen" not in rows[0]
    assert client.get("/exports/" + job["job_id"]).json() == job
    assert all(stream.closed for stream in s3.streams)
    assert len(s3.objects) == 1


def test_empty_header_only_and_zero_price_are_distinct(exports_api):
    client, repo, _, _, _ = exports_api
    empty = create(client).json()
    assert empty["row_count"] == empty["sale_count"] == 0
    assert download(client, empty) == []
    insert(repo, 1, "2026-11-01", [(TEA, 0, 3), (TEA, 0, 2)])
    job = create(client).json()
    assert (
        job["amount_yen"],
        job["sale_count"],
        job["quantity"],
        job["row_count"],
    ) == (0, 1, 5, 2)
    assert len(download(client, job)) == 2


def test_product_filter_and_no_master_dependency(exports_api):
    client, repo, _, _, _ = exports_api
    fixture(repo)
    job = create(client, {**BODY, "product_id": TEA.upper()}).json()
    assert (
        job["amount_yen"],
        job["sale_count"],
        job["quantity"],
        job["row_count"],
    ) == (330, 1, 1, 1)
    assert [x["product_id"] for x in download(client, job)] == [TEA]
    unknown = create(client, {**BODY, "product_id": str(uuid4())}).json()
    assert unknown["row_count"] == 0


def test_first_result_replay_immutable_after_sale_change_and_no_read_or_upload(
    exports_api,
):
    client, repo, s3, service, _ = exports_api
    fixture(repo)
    key = str(uuid4())
    first = create(client, key=key).json()
    original = client.get(first["download_url"]).content
    insert(repo, 1, "2026-10-30", [(COFFEE, 100, 1)], version=3)
    with patch.object(
        repo, "query_page", side_effect=AssertionError("No regeneration")
    ):
        replay = create(client, key=key)
    assert replay.status_code == 201 and replay.json() == first
    assert replay.headers["idempotency-replayed"] == "true"
    assert len(s3.puts) == 1 and client.get(first["download_url"]).content == original
    newer = create(client).json()
    assert newer["amount_yen"] == 650 and newer["job_id"] != first["job_id"]
    changed = create(client, {**BODY, "end_date": "2026-11-01"}, key=key)
    assert (
        changed.status_code == 409
        and changed.json()["error"]["code"] == "IDEMPOTENCY_CONFLICT"
    )


def test_concurrent_same_key_winner_keeps_one_metadata_and_object(exports_api):
    client, repo, s3, service, _ = exports_api
    fixture(repo)
    key = str(uuid4())
    winners = []
    repo.before_transaction = lambda: winners.append(
        service.create(ExportRequest(**BODY), key).body
    )
    result = create(client, key=key)
    assert result.status_code == 201 and result.json() == winners[0]
    assert result.headers["idempotency-replayed"] == "true"
    assert len(s3.objects) == 1 and len(s3.puts) == 2
    assert download(client, result.json())


def test_commit_response_lost_recovered_without_deleting_committed_object(exports_api):
    client, repo, s3, service, _ = exports_api
    original = repo.transact

    def lost(writes):
        original(writes)
        raise StorageError("PRIVATE")

    with patch.object(repo, "transact", side_effect=lost):
        response = create(client)
    assert (
        response.status_code == 201
        and response.headers["idempotency-replayed"] == "true"
    )
    assert len(s3.objects) == 1 and download(client, response.json()) == []


def test_unknown_commit_keeps_unreferenced_object_and_retry_can_complete(exports_api):
    client, repo, s3, _, _ = exports_api
    key = str(uuid4())
    with patch.object(repo, "transact", side_effect=StorageError("PRIVATE")):
        response = create(client, key=key)
    assert response.status_code == 503 and "PRIVATE" not in response.text
    assert len(s3.objects) == 1
    assert not [x for x in repo.items.values() if x.get("receipt")]
    assert create(client, key=key).status_code == 201
    assert len(s3.objects) == 2


def test_known_conflict_cleanup_and_safe_retry(exports_api):
    client, repo, s3, _, _ = exports_api
    with patch.object(repo, "transact", side_effect=StorageConflict("PRIVATE")):
        r = create(client)
    assert r.status_code == 503 and not s3.objects
    assert create(client).status_code == 201


def test_upload_failure_never_commits_success(exports_api):
    client, repo, s3, _, _ = exports_api
    with patch.object(
        s3,
        "put_object",
        side_effect=ClientError(
            {"Error": {"Code": "NoSuchBucket", "Message": "PRIVATE"}}, "PutObject"
        ),
    ):
        r = create(client)
    assert r.status_code == 503 and "PRIVATE" not in r.text
    assert repo.items == {} and not s3.objects


def test_expiry_exact_boundary_and_replay_does_not_refresh_expiry(exports_api):
    client, _, _, _, clock = exports_api
    key = str(uuid4())
    job = create(client, key=key).json()
    clock[0] += timedelta(hours=24) - timedelta(microseconds=1)
    assert client.get(job["download_url"]).status_code == 200
    clock[0] += timedelta(microseconds=1)
    for url in [job["download_url"], "/exports/" + job["job_id"]]:
        r = client.get(url)
        assert r.status_code == 410 and r.json()["error"]["code"] == "EXPORT_EXPIRED"
    assert create(client, key=key).json() == job


def test_store_actor_and_storage_key_boundaries(exports_api):
    client, repo, s3, service, _ = exports_api
    job = create(client).json()
    with patch.object(service, "actor", "other"):
        assert client.get(job["download_url"]).status_code == 404
    other = ExportService(ExportRepo("other"), service.storage)
    with pytest.raises(Exception) as e:
        other.get(job["job_id"])
    assert e.value.code == "EXPORT_NOT_FOUND"
    record = repo.items[
        (repo.key("EXPORTS", "JOB#" + job["job_id"])["PK"], "JOB#" + job["job_id"])
    ]
    record["object_key"] = (
        "exports/other/" + job["job_id"] + "/" + str(uuid4()) + ".csv"
    )
    assert client.get(job["download_url"]).status_code == 503
    assert s3.reads == []


@pytest.mark.parametrize(
    "change",
    [
        {"filename": "../../private"},
        {"download_url": "https://example.invalid/private"},
        {"sha256": "bad"},
        {"row_count": 10001},
        {"byte_size": 2097153},
        {"quantity": -1},
        {"status": "queued"},
        {"completed_at": "bad"},
        {"expires_at": "2026-11-02T00:00:00Z"},
    ],
)
def test_corrupt_receipt_fails_closed(exports_api, change):
    client, repo, _, _, _ = exports_api
    job = create(client).json()
    record = next(x for x in repo.items.values() if "receipt" in x)
    record["receipt"].update(change)
    assert client.get(job["download_url"]).status_code == 503


@pytest.mark.parametrize("data", [b"bad", b"\xef\xbb\xbfchanged"])
def test_corrupt_bytes_fail_digest_and_close_stream(exports_api, data):
    client, _, s3, _, _ = exports_api
    job = create(client).json()
    item = next(iter(s3.objects.values()))
    item["Body"] = data
    assert client.get(job["download_url"]).status_code == 503
    assert s3.streams[-1].closed


@pytest.mark.parametrize(
    "name",
    [
        "=1+2",
        "+CMD",
        "-1+2",
        "@SUM(A1)",
        "\t=1+2",
        "\rtest",
        "\nname",
        "  =1+2",
        "＝1+2",
        "＋SUM(1)",
        "－1",
        "＠A1",
        "\ufeff=1+2",
        "\u200b=1+2",
    ],
)
def test_formula_text_prefixed(name):
    assert safe_text(name) == "'" + name


def test_csv_quoting_unicode_crlf_and_formula_guard(exports_api):
    client, repo, _, _, _ = exports_api
    sale = insert(repo, 1, "2026-11-01", [(TEA, 330, 1)])
    name = '=SUM(1,2)"紅茶\n🍵'
    item = repo.items[
        (repo.key("DAY#2026-11-01", "SALE#" + sale["id"])["PK"], "SALE#" + sale["id"])
    ]
    item["lines"][0]["product_name"] = name
    job = create(client).json()
    rows = download(client, job)
    assert rows[0]["product_name"] == "'" + name
    body = client.get(job["download_url"]).content
    assert b"\r\n" in body and b'""' in body
    assert rows[0]["unit_price_yen"] == "330" and rows[0]["line_amount_yen"] == "330"


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"start_date": "2026-02-30", "end_date": "2026-03-01"},
        {**BODY, "end_date": "2026-01-01"},
        {"start_date": "2024-01-01", "end_date": "2025-01-01"},
        {**BODY, "product_id": None},
        {**BODY, "product_id": "bad"},
        {**BODY, "product_id": COFFEE.replace("-", "")},
        {**BODY, "group_by": "day"},
        {**BODY, "status": "all"},
        {**BODY, "bucket": "PRIVATE"},
        {**BODY, "key": "PRIVATE"},
    ],
)
def test_invalid_criteria_rejected_without_upload(exports_api, body):
    client, _, s3, _, _ = exports_api
    r = create(client, body)
    assert r.status_code == 422 and not s3.puts


@pytest.mark.parametrize("bound", ["rows", "bytes", "query", "sales"])
def test_export_budgets_abort_without_saved_partial(exports_api, bound):
    client, repo, s3, _, _ = exports_api
    fixture(repo)
    module = (
        "sales_manager_api.csv_exports"
        if bound in {"rows", "bytes"}
        else "sales_manager_api.reports"
    )
    symbol = {
        "rows": "MAX_CSV_ROWS",
        "bytes": "MAX_CSV_BYTES",
        "query": "QUERY_BUDGET",
        "sales": "SALE_BUDGET",
    }[bound]
    with patch(module + "." + symbol, 1):
        r = create(client)
    assert r.status_code in {422, 503} and not s3.puts
    assert not [x for x in repo.items.values() if "receipt" in x]


@pytest.mark.parametrize("key", ["bad", "", None])
def test_idempotency_header_required(exports_api, key):
    client, _, s3, _, _ = exports_api
    r = client.post(
        "/exports/sales",
        json=BODY,
        headers={} if key is None else {"Idempotency-Key": key},
    )
    assert r.status_code in {400, 422} and not s3.puts


def test_query_overrides_forbidden_and_missing_id_safe(exports_api):
    client, _, _, _, _ = exports_api
    r = client.post(
        "/exports/sales?bucket=PRIVATE",
        json=BODY,
        headers={"Idempotency-Key": str(uuid4())},
    )
    assert r.status_code == 422
    assert client.get("/exports/" + str(uuid4())).status_code == 404
    assert (
        client.get("/exports/" + str(uuid4()) + "/download?key=PRIVATE").status_code
        == 422
    )


@pytest.mark.parametrize(
    "method,path",
    [
        ("post", "/exports/sales"),
        ("get", "/exports/00000000-0000-4000-8000-000000000001"),
        ("get", "/exports/00000000-0000-4000-8000-000000000001/download"),
    ],
)
def test_aws_mode_rejects_before_both_sdk_factories(method, path):
    with (
        patch(
            "sales_manager_api.sale_routes.dynamodb_client",
            side_effect=AssertionError("No SDK"),
        ),
        patch(
            "sales_manager_api.export_routes.s3_client",
            side_effect=AssertionError("No SDK"),
        ),
    ):
        with TestClient(
            create_app(Settings(APP_ENV="aws", AWS_REGION="ap-northeast-1"))
        ) as client:
            r = client.request(
                method, path, **({"json": BODY} if method == "post" else {})
            )
    assert r.status_code == 503


@pytest.mark.parametrize(
    "missing",
    [
        "job_id",
        "status",
        "criteria",
        "created_at",
        "completed_at",
        "expires_at",
        "download_url",
        "filename",
        "row_count",
        "byte_size",
        "sha256",
        "amount_yen",
        "sale_count",
        "quantity",
    ],
)
def test_missing_receipt_fields_are_not_filled_with_defaults(exports_api, missing):
    client, repo, _, _, _ = exports_api
    job = create(client).json()
    record = next(x for x in repo.items.values() if "receipt" in x)
    del record["receipt"][missing]
    assert client.get(job["download_url"]).status_code == 503


def test_timestamp_fraction_after_whole_second_compares_datetimes(exports_api):
    client, _, _, service, clock = exports_api
    start = clock[0]
    with patch.object(
        service, "clock", side_effect=[start, start + timedelta(microseconds=1)]
    ):
        response = create(client)
    assert response.status_code == 201
    assert response.json()["completed_at"].endswith(".000001Z")


def test_expiry_timestamp_must_be_utc(exports_api):
    client, repo, _, _, _ = exports_api
    job = create(client).json()
    record = next(x for x in repo.items.values() if "receipt" in x)
    record["receipt"]["expires_at"] = "2026-11-03T09:00:00+09:00"
    assert client.get(job["download_url"]).status_code == 503


@pytest.mark.parametrize(
    "name", ["\u3000＝1+2", "\u00a0+CMD", "\u200b \t＝1+2", "﹦1+2", "⁺1"]
)
def test_unicode_spaces_and_compatibility_formula_markers(name):
    assert safe_text(name) == "'" + name


def test_loser_cleanup_failure_preserves_winning_success(exports_api):
    client, repo, s3, service, _ = exports_api
    key = str(uuid4())
    winners = []
    repo.before_transaction = lambda: winners.append(
        service.create(ExportRequest(**BODY), key).body
    )
    error = ClientError(
        {"Error": {"Code": "AccessDenied", "Message": "PRIVATE"}}, "DeleteObject"
    )
    with patch.object(s3, "delete_object", side_effect=error):
        response = create(client, key=key)
    assert response.status_code == 201 and response.json() == winners[0]
    assert len(s3.objects) == 2
    assert download(client, response.json()) == []
