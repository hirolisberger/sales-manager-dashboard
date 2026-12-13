import csv
import io
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from unittest.mock import Mock, patch
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sales_manager_api.app import create_app
from sales_manager_api.import_models import COLUMNS, ImportCommit
from sales_manager_api.import_routes import importer
from sales_manager_api.imports import ImportService
from sales_manager_api.repository import DynamoRepository, StorageConflict, StorageError
from sales_manager_api.settings import Settings
from test_products_api import MemoryRepository


class ImportRepo(MemoryRepository):
    def __init__(self):
        super().__init__()
        self.last_writes = []

    def transact(self, writes):
        self.last_writes = deepcopy(writes)
        DynamoRepository(
            Mock(), self.table, self.prefix.removeprefix("STORE#").removesuffix("#")
        ).transact(writes)
        if self.before_transaction:
            callback, self.before_transaction = self.before_transaction, None
            callback()
        for w in writes:
            old = self.get(w.item)
            if w.condition == "attribute_not_exists(PK)":
                valid = old is None
            elif "#active" in w.condition:
                valid = (
                    old
                    and old["version"] == w.values[":v"]
                    and old["is_active"] is True
                )
            elif "#a" in w.condition:
                valid = (
                    old
                    and old["version"] == w.values[":v"]
                    and old["is_active"] is True
                )
            elif "#f" in w.condition:
                valid = (
                    old
                    and old["fingerprint"] == w.values[":f"]
                    and old["sale_id"] == w.values[":s"]
                )
            else:
                raise AssertionError("Unhandled condition")
            if not valid:
                raise StorageConflict("PRIVATE")
        for w in writes:
            if w.kind == "put":
                self.items[(w.item["PK"], w.item["SK"])] = deepcopy(w.item)


def product(repo, code="COFFEE", *, active=True):
    pid = str(uuid4())
    p = {
        "id": pid,
        "code": code,
        "name": "保存時の名称",
        "default_unit_price_yen": 550,
        "is_active": active,
        "version": 1,
        "created_at": "2026-01-01T00:00:00Z",
        "updated_at": "2026-01-01T00:00:00Z",
    }
    for item in [
        {**repo.key("PRODUCTS", "PRODUCT#" + pid), **p},
        {**repo.key("PRODUCT_CODES", "CODE#" + code), "product_id": pid},
    ]:
        repo.items[(item["PK"], item["SK"])] = item
    return p


def text(rows=None, bom=True):
    stream = io.StringIO(newline="")
    writer = csv.writer(stream, quoting=csv.QUOTE_ALL, lineterminator="\r\n")
    writer.writerow(COLUMNS)
    writer.writerows(
        rows
        if rows is not None
        else [
            ("A", "2026-01-01", "COFFEE", 550, 2),
            ("A", "2026-01-01", "TEA", 330, 1),
            ("B", "2026-01-02", "COFFEE", 550, 1),
        ]
    )
    return ("\ufeff" if bom else "") + stream.getvalue()


@pytest.fixture
def import_api():
    repo = ImportRepo()
    coffee = product(repo)
    tea = product(repo, "TEA")
    clock = [datetime(2026, 1, 3, tzinfo=UTC)]
    service = ImportService(repo, clock=lambda: clock[0])
    app = create_app(Settings(APP_ENV="test"))
    app.dependency_overrides[importer] = lambda: service
    with TestClient(app) as client:
        yield client, repo, service, clock, coffee, tea


def preview(client, value=None):
    return client.post(
        "/imports/sales/preview", json={"csv_text": text() if value is None else value}
    )


def commit(client, value=None, token=None, key=None):
    value = text() if value is None else value
    token = preview(client, value).json()["preview_hash"] if token is None else token
    return client.post(
        "/imports/sales",
        json={"csv_text": value, "preview_hash": token},
        headers={"Idempotency-Key": key or str(uuid4())},
    )


def test_preview_no_writes_and_atomic_multi_sale_history(import_api):
    client, repo, _, _, coffee, _ = import_api
    before = deepcopy(repo.items)
    p = preview(client)
    assert p.status_code == 200 and p.json()["valid"] is True
    assert repo.items == before
    assert (
        p.json()["row_count"],
        p.json()["created_sale_count"],
        p.json()["amount_yen"],
        p.json()["quantity"],
    ) == (3, 2, 1980, 4)
    response = commit(client, token=p.json()["preview_hash"])
    assert response.status_code == 201, response.text
    body = response.json()
    assert (
        body["created_sale_count"] == 2
        and response.headers["idempotency-replayed"] == "false"
    )
    assert len(repo.last_writes) == 11
    for item in body["items"]:
        current = repo.get(repo.key("SALE#" + item["sale_id"], "CURRENT"))
        history = repo.get(repo.key("SALE#" + item["sale_id"], "REV#0000000001"))
        assert (
            current["version"] == 1
            and history["after"]["id"] == current["id"]
            and history["operation"] == "created"
        )
        assert current["lines"][0]["product_name"] == "保存時の名称"
        assert (
            repo.get(repo.key("DAY#" + current["sale_date"], "SALE#" + current["id"]))[
                "id"
            ]
            == current["id"]
        )


def test_replay_first_response_before_catalog_or_dates_revalidation(import_api):
    client, repo, service, clock, coffee, _ = import_api
    value = text()
    token = preview(client, value).json()["preview_hash"]
    key = str(uuid4())
    first = commit(client, value, token, key).json()
    repo.items[(repo.prefix + "PRODUCTS", "PRODUCT#" + coffee["id"])]["is_active"] = (
        False
    )
    clock[0] -= timedelta(days=365)
    with patch.object(repo, "transact", side_effect=AssertionError("No write")):
        replay = commit(client, value, token, key)
    assert (
        replay.status_code == 201
        and replay.json() == first
        and replay.headers["idempotency-replayed"] == "true"
    )
    assert commit(client, value + "\n", token, key).status_code == 409


def test_new_key_same_business_ids_and_bom_or_newline_change_skip(import_api):
    client, repo, _, _, _, _ = import_api
    first = commit(client).json()
    before = len(repo.items)
    again = text(bom=False).replace("\r\n", "\n")
    p = preview(client, again).json()
    assert (
        p["created_sale_count"] == 0
        and p["duplicate_sale_count"] == 2
        and p["amount_yen"] == 0
    )
    response = commit(client, again, p["preview_hash"])
    assert response.status_code == 201
    assert (
        response.json()["created_sale_count"] == 0 and response.json()["quantity"] == 0
    )
    assert {x["sale_id"] for x in response.json()["items"]} == {
        x["sale_id"] for x in first["items"]
    }
    assert len(repo.items) == before + 1


def test_conflicting_external_id_rejects_whole_file(import_api):
    client, repo, _, _, _, _ = import_api
    commit(client)
    before = deepcopy(repo.items)
    value = text(
        [("A", "2026-01-01", "COFFEE", 100, 1), ("C", "2026-01-01", "TEA", 330, 1)]
    )
    p = preview(client, value).json()
    assert not p["valid"] and p["errors"][0]["code"] == "EXTERNAL_ID_CONFLICT"
    assert commit(client, value, "0" * 64).status_code == 422 and repo.items == before


def test_existing_cancelled_sale_is_not_recreated(import_api):
    client, repo, _, _, _, _ = import_api
    first = commit(client).json()
    sale_id = first["items"][0]["sale_id"]
    repo.items[(repo.prefix + "SALE#" + sale_id, "CURRENT")]["status"] = "cancelled"
    response = commit(client)
    assert response.status_code == 201 and response.json()["created_sale_count"] == 0
    assert repo.get(repo.key("SALE#" + sale_id, "CURRENT"))["status"] == "cancelled"


def test_mixed_duplicate_and_new_are_one_transaction(import_api):
    client, repo, _, _, _, _ = import_api
    commit(client, text([("A", "2026-01-01", "COFFEE", 550, 1)]))
    value = text(
        [("A", "2026-01-01", "COFFEE", 550, 1), ("C", "2026-01-01", "TEA", 330, 1)]
    )
    r = commit(client, value)
    assert (
        r.status_code == 201
        and r.json()["created_sale_count"] == r.json()["duplicate_sale_count"] == 1
    )
    assert r.json()["amount_yen"] == 330


@pytest.mark.parametrize("kind", ["price", "name", "inactive", "duplicate"])
def test_preview_change_or_race_rejects_all_new_sales(import_api, kind):
    client, repo, _, _, coffee, _ = import_api
    value = text()
    p = preview(client, value).json()

    def change():
        old = repo.items[(repo.prefix + "PRODUCTS", "PRODUCT#" + coffee["id"])]
        if kind == "inactive":
            old["is_active"] = False
        elif kind == "duplicate":
            commit(client, value, p["preview_hash"])
        else:
            old["name"] = "変更後"
            old["version"] += 1

    repo.before_transaction = change
    r = commit(client, value, p["preview_hash"])
    assert r.status_code == 409
    currents = [x for x in repo.items.values() if x["SK"] == "CURRENT"]
    assert len(currents) == (2 if kind == "duplicate" else 0)


def test_new_state_between_preview_and_commit_needs_new_preview(import_api):
    client, repo, _, _, coffee, _ = import_api
    p = preview(client).json()
    record = repo.items[(repo.prefix + "PRODUCTS", "PRODUCT#" + coffee["id"])]
    record["version"] += 1
    before = deepcopy(repo.items)
    r = commit(client, token=p["preview_hash"])
    assert (
        r.status_code == 409
        and r.json()["error"]["code"] == "PREVIEW_CHANGED"
        and repo.items == before
    )


def test_concurrent_same_request_key_returns_winning_receipt(import_api):
    client, repo, service, _, _, _ = import_api
    value = text()
    token = preview(client, value).json()["preview_hash"]
    key = str(uuid4())
    winners = []
    repo.before_transaction = lambda: winners.append(
        service.commit(ImportCommit(csv_text=value, preview_hash=token), key)[0]
    )
    r = commit(client, value, token, key)
    assert (
        r.status_code == 201
        and r.json() == winners[0]
        and r.headers["idempotency-replayed"] == "true"
    )
    assert len([x for x in repo.items.values() if x["SK"] == "CURRENT"]) == 2


def test_unknown_commit_response_can_recover_first_success(import_api):
    client, repo, _, _, _, _ = import_api
    p = preview(client).json()
    original = repo.transact

    def lost(writes):
        original(writes)
        raise StorageError("PRIVATE")

    with patch.object(repo, "transact", side_effect=lost):
        r = commit(client, token=p["preview_hash"])
    assert r.status_code == 201 and r.headers["idempotency-replayed"] == "true"


def test_storage_failure_has_no_partial_sales_and_retry_same_key(import_api):
    client, repo, _, _, _, _ = import_api
    p = preview(client).json()
    key = str(uuid4())
    before = deepcopy(repo.items)
    with patch.object(repo, "transact", side_effect=StorageError("PRIVATE")):
        r = commit(client, token=p["preview_hash"], key=key)
    assert r.status_code == 503 and "PRIVATE" not in r.text and repo.items == before
    assert commit(client, token=p["preview_hash"], key=key).status_code == 201


@pytest.mark.parametrize(
    "field,value",
    [
        (0, "=FORMULA"),
        (0, "x" * 65),
        (1, "2026-02-30"),
        (1, "2027-01-01"),
        (2, "MISSING"),
        (2, "lower"),
        (3, "1.5"),
        (3, "-1"),
        (3, "1e2"),
        (3, "10000000"),
        (3, "01"),
        (4, "0"),
        (4, "1.5"),
        (4, "10000"),
        (4, "１"),
    ],
)
def test_row_errors_no_input_echo_or_writes(import_api, field, value):
    client, repo, _, _, _, _ = import_api
    row = ["A", "2026-01-01", "COFFEE", "550", "2"]
    row[field] = value
    before = deepcopy(repo.items)
    r = preview(client, text([row]))
    assert r.status_code == 200 and not r.json()["valid"]
    assert (
        r.json()["errors"][0]["row"] == 2
        and r.json()["preview_hash"] is None
        and repo.items == before
    )
    assert value not in str([e["message"] for e in r.json()["errors"]]) or value in {
        "1.5",
        "0",
    }


@pytest.mark.parametrize(
    "value",
    [
        "",
        "a,b\n",
        "sale_id,sale_version,sale_date\n",
        "\ufeff\ufeffa,b\n",
        "a;b\n",
        '"external_sale_id',
        "external_sale_id,sale_date,product_code,unit_price_yen,quantity\nA,2026-01-01,COFFEE,550\n",
        text([]),
        text([("A", "2026-01-01", "COFFEE", 1, 1)]) + "\r\n",
    ],
)
def test_bad_csv_headers_empty_quotes_and_columns(import_api, value):
    client, repo, _, _, _, _ = import_api
    before = deepcopy(repo.items)
    r = preview(client, value)
    assert r.status_code in {200, 422}
    if r.status_code == 200:
        assert not r.json()["valid"]
    assert repo.items == before


def test_inactive_product_error_and_duplicate_can_skip_inactive(import_api):
    client, repo, _, _, coffee, _ = import_api
    commit(client)
    repo.items[(repo.prefix + "PRODUCTS", "PRODUCT#" + coffee["id"])]["is_active"] = (
        False
    )
    assert preview(client).json()["valid"]
    p = preview(client, text([("C", "2026-01-01", "COFFEE", 0, 1)])).json()
    assert not p["valid"] and p["errors"][0]["code"] == "PRODUCT_INACTIVE"


def test_group_date_and_total_limits(import_api):
    client, repo, _, _, _, _ = import_api
    for value in [
        text([("A", "2026-01-01", "COFFEE", 1, 1), ("A", "2026-01-02", "TEA", 1, 1)]),
        text([("A", "2026-01-01", "COFFEE", 9999999, 9999)]),
        text([(str(i), "2026-01-01", "COFFEE", 1, 1) for i in range(6)]),
        text([("A", "2026-01-01", "COFFEE", 1, 1)] * 21),
        text([("A", "2026-01-01", "COFFEE", 1, 1)]) + " " * 65536,
    ]:
        r = preview(client, value)
        assert r.status_code == 422 or not r.json()["valid"]


def test_worst_case_41_actions_and_twenty_product_checks(import_api):
    client, repo, _, _, _, _ = import_api
    rows = []
    for i in range(20):
        product(repo, "SKU" + str(i))
        rows.append((str(i // 4), "2026-01-01", "SKU" + str(i), 1, 1))
    response = commit(client, text(rows))
    assert response.status_code == 201 and len(repo.last_writes) == 41


def test_zero_price_integer_total_and_jst_boundary(import_api):
    client, repo, _, clock, _, _ = import_api
    clock[0] = datetime(2026, 1, 2, 15, tzinfo=UTC)
    r = commit(client, text([("A", "2026-01-03", "COFFEE", 0, 1)]))
    assert (
        r.status_code == 201
        and r.json()["amount_yen"] == 0
        and r.json()["quantity"] == 1
    )


def test_invalid_transport_headers_queries_and_body_limits(import_api):
    client, _, _, _, _, _ = import_api
    assert (
        client.post(
            "/imports/sales/preview",
            content="{}",
            headers={"content-type": "text/plain"},
        ).status_code
        == 415
    )
    assert (
        client.post(
            "/imports/sales/preview",
            content='{"csv_text":"x","csv_text":"y"}',
            headers={"content-type": "application/json"},
        ).status_code
        == 400
    )
    assert (
        client.post(
            "/imports/sales/preview",
            content="x" * 409601,
            headers={"content-type": "application/json"},
        ).status_code
        == 413
    )
    assert (
        client.post(
            "/imports/sales/preview?store_id=outside", json={"csv_text": text()}
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/imports/sales", json={"csv_text": text(), "preview_hash": "0" * 64}
        ).status_code
        == 400
    )


@pytest.mark.parametrize("path", ["/imports/sales/preview", "/imports/sales"])
def test_aws_mode_disabled_before_sdk(path):
    with patch(
        "sales_manager_api.sale_routes.dynamodb_client",
        side_effect=AssertionError("No SDK"),
    ):
        with TestClient(
            create_app(Settings(APP_ENV="aws", AWS_REGION="ap-northeast-1"))
        ) as client:
            r = client.post(path, json={"csv_text": text()})
    assert r.status_code == 503


def test_error_cap_and_no_raw_input_echo(import_api):
    client, repo, _, _, _, _ = import_api
    before = deepcopy(repo.items)
    raw = text([("SECRET@ID", "not-a-date", "private-code", "1.1", "0")] * 20)
    p = preview(client, raw).json()
    assert not p["valid"] and len(p["errors"]) == 50 and p["errors_truncated"]
    assert "SECRET" not in str(p) and "private-code" not in str(p)
    assert repo.items == before


@pytest.mark.parametrize(
    "field,value", [("sale_id", "outside"), ("fingerprint", "bad")]
)
def test_corrupt_dedup_index_is_safe_503(import_api, field, value):
    client, repo, _, _, _, _ = import_api
    commit(client)
    repo.items[(repo.prefix + "CSV_IMPORT_IDS", "EXTERNAL#A")][field] = value
    r = preview(client)
    assert r.status_code == 503 and "outside" not in r.text


def test_store_scopes_external_ids_and_receipts(import_api):
    _, repo, service, clock, _, _ = import_api
    key = str(uuid4())
    first = service.commit(
        ImportCommit(
            csv_text=text(), preview_hash=service.preview(text())["preview_hash"]
        ),
        key,
    )[0]
    other = ImportRepo()
    other.prefix = "STORE#other#"
    other.items = repo.items
    product(other)
    product(other, "TEA")
    service2 = ImportService(other, clock=lambda: clock[0])
    p = service2.preview(text())
    assert p["created_sale_count"] == 2
    second = service2.commit(
        ImportCommit(csv_text=text(), preview_hash=p["preview_hash"]), key
    )[0]
    assert {i["sale_id"] for i in first["items"]}.isdisjoint(
        i["sale_id"] for i in second["items"]
    )
    assert service.preview(text())["duplicate_sale_count"] == 2
    assert service2.preview(text())["duplicate_sale_count"] == 2
