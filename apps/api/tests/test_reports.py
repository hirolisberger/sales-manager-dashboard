from copy import deepcopy
from datetime import date
from unittest.mock import patch
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sales_manager_api.app import create_app
from sales_manager_api.errors import ApplicationError
from sales_manager_api.report_models import MAX_REPORT_VALUE, ReportTotals
from sales_manager_api.report_routes import report_reader
from sales_manager_api.reports import Counter, ReportQuery, ReportReader
from sales_manager_api.repository import StorageError
from sales_manager_api.settings import Settings
from test_sale_queries import COFFEE, TEA, ReadMemoryRepository, seed_sale

PARAMS = {"start_date": "2026-10-30", "end_date": "2026-11-02"}
ENDPOINTS = ["/reports/sales", "/reports/products"]


def insert(repo, n, day, lines=None, *, status="confirmed", version=1):
    sale = seed_sale(repo, n, day, status=status, version=version)
    if lines is not None:
        sale["lines"] = [
            {
                "line_id": str(uuid4()),
                "line_no": i + 1,
                "product_id": pid,
                "product_code": "COFFEE" if pid == COFFEE else "TEA",
                "product_name": "保存時の名称",
                "unit_price_yen": price,
                "quantity": quantity,
                "line_amount_yen": price * quantity,
            }
            for i, (pid, price, quantity) in enumerate(lines)
        ]
        sale["total_amount_yen"] = sum(
            line["line_amount_yen"] for line in sale["lines"]
        )
    for key in [
        repo.key("SALE#" + sale["id"], "CURRENT"),
        repo.key("DAY#" + day, "SALE#" + sale["id"]),
    ]:
        repo.items[(key["PK"], key["SK"])] = {**key, **deepcopy(sale)}
    return sale


@pytest.fixture
def reports_api():
    repo = ReadMemoryRepository()
    app = create_app(Settings(APP_ENV="test"))
    app.dependency_overrides[report_reader] = lambda: ReportReader(repo)
    with TestClient(app) as client:
        yield client, repo


def get(client, path=ENDPOINTS[0], **extra):
    params = {**PARAMS, **({"group_by": "day"} if path.endswith("sales") else {})}
    params.update(extra)
    return client.get(path, params=params)


def fixture(repo):
    insert(repo, 1, "2026-10-30")
    insert(repo, 2, "2026-11-01", [(COFFEE, 550, 1)], version=3)
    insert(repo, 3, "2026-11-02", [(TEA, 330, 8)], status="cancelled", version=2)
    insert(repo, 4, "2026-10-29")
    insert(repo, 5, "2026-11-03")


def test_daily_zero_fill_latest_confirmed_and_inclusive_bounds(
    reports_api, contract_validator
):
    client, repo = reports_api
    fixture(repo)
    response = get(client)
    assert response.status_code == 200
    body = response.json()
    contract_validator("SalesReport", body)
    assert response.headers["cache-control"] == "no-store"
    assert {k: body[k] for k in ["amount_yen", "quantity", "sale_count"]} == {
        "amount_yen": 1980,
        "quantity": 4,
        "sale_count": 2,
    }
    assert body["rows"] == [
        {"bucket": day, "amount_yen": amount, "sale_count": count, "quantity": qty}
        for day, amount, count, qty in [
            ("2026-10-30", 1430, 1, 3),
            ("2026-10-31", 0, 0, 0),
            ("2026-11-01", 550, 1, 1),
            ("2026-11-02", 0, 0, 0),
        ]
    ]
    assert [q[0] for q in repo.queries] == [
        r["bucket"].join(["DAY#", ""]) for r in body["rows"]
    ]
    assert all(q[1] == 100 and q[3] is True for q in repo.queries)


def test_monthly_totals_match_daily_and_zero_buckets(reports_api, contract_validator):
    client, repo = reports_api
    fixture(repo)
    daily = get(client).json()
    body = get(client, group_by="month").json()
    contract_validator("SalesReport", body)
    assert body["rows"] == [
        {"bucket": "2026-10", "amount_yen": 1430, "quantity": 3, "sale_count": 1},
        {"bucket": "2026-11", "amount_yen": 550, "quantity": 1, "sale_count": 1},
    ]
    for k in ["amount_yen", "quantity", "sale_count"]:
        assert sum(row[k] for row in body["rows"]) == body[k] == daily[k]
    empty = get(
        client, start_date="2026-08-30", end_date="2026-10-01", group_by="month"
    ).json()
    assert [row["bucket"] for row in empty["rows"]] == ["2026-08", "2026-09", "2026-10"]
    assert empty["amount_yen"] == empty["sale_count"] == empty["quantity"] == 0


def test_product_rows_and_total_sale_count_not_sum_of_product_counts(
    reports_api, contract_validator
):
    client, repo = reports_api
    fixture(repo)
    body = get(client, ENDPOINTS[1]).json()
    contract_validator("ProductReport", body)
    assert body["rows"] == [
        {"product_id": COFFEE, "amount_yen": 1650, "quantity": 3, "sale_count": 2},
        {"product_id": TEA, "amount_yen": 330, "quantity": 1, "sale_count": 1},
    ]
    assert body["sale_count"] == 2
    assert sum(row["sale_count"] for row in body["rows"]) == 3
    for k in ["amount_yen", "quantity"]:
        assert sum(row[k] for row in body["rows"]) == body[k]


@pytest.mark.parametrize("path", ENDPOINTS)
def test_product_filter_uses_only_matching_lines_without_master_lookup(
    reports_api, path
):
    client, repo = reports_api
    fixture(repo)
    with patch.object(repo, "get", side_effect=AssertionError("No product lookup")):
        body = get(client, path, product_id=TEA.upper()).json()
    assert body["amount_yen"] == 330 and body["quantity"] == body["sale_count"] == 1
    zero = get(client, path, product_id=str(uuid4())).json()
    assert zero["amount_yen"] == zero["sale_count"] == zero["quantity"] == 0
    if path.endswith("products"):
        assert zero["rows"] == []
    else:
        assert len(zero["rows"]) == 4


def test_repeated_sku_lines_and_zero_price_count_once_each_sale(reports_api):
    client, repo = reports_api
    insert(repo, 1, "2026-11-01", [(TEA, 550, 2), (TEA, 330, 1)])
    insert(repo, 2, "2026-11-01", [(COFFEE, 0, 5)])
    body = get(client, ENDPOINTS[1]).json()
    assert body["rows"] == [
        {"product_id": COFFEE, "amount_yen": 0, "quantity": 5, "sale_count": 1},
        {"product_id": TEA, "amount_yen": 1430, "quantity": 3, "sale_count": 1},
    ]
    assert (
        body["amount_yen"] == 1430 and body["quantity"] == 8 and body["sale_count"] == 2
    )


@pytest.mark.parametrize("path", ENDPOINTS)
@pytest.mark.parametrize(
    "extra",
    [
        {"start_date": ""},
        {"end_date": ""},
        {"start_date": "2026-1-01"},
        {"start_date": "2026-02-29"},
        {"start_date": "0000-01-01"},
        {"start_date": "2026-11-03"},
        {"end_date": "9999-12-31"},
        {"product_id": ""},
        {"product_id": "bad"},
        {"status": "cancelled"},
        {"cursor": "anything"},
        {"limit": "10"},
        {"unknown": "PRIVATE_MARKER"},
    ],
)
def test_reject_unknown_and_invalid_conditions(
    reports_api, path, extra, contract_validator
):
    r = get(reports_api[0], path, **extra)
    assert r.status_code == 422 and r.json()["error"]["code"] == "VALIDATION_ERROR"
    contract_validator("Error", r.json())
    assert "PRIVATE_MARKER" not in r.text


@pytest.mark.parametrize("path", ENDPOINTS)
@pytest.mark.parametrize(
    "params", [{}, {"start_date": "2026-01-01"}, {"end_date": "2026-01-01"}]
)
def test_missing_required_dates(reports_api, path, params):
    assert reports_api[0].get(path, params=params).status_code == 422


@pytest.mark.parametrize("group", [None, "", "daily", "year", "DAY"])
def test_sales_report_requires_day_or_month(reports_api, group):
    params = dict(PARAMS)
    if group is not None:
        params["group_by"] = group
    assert reports_api[0].get(ENDPOINTS[0], params=params).status_code == 422


def test_product_report_rejects_group_by(reports_api):
    assert get(reports_api[0], ENDPOINTS[1], group_by="day").status_code == 422


@pytest.mark.parametrize("path", ENDPOINTS)
@pytest.mark.parametrize("name", ["start_date", "end_date", "product_id", "group_by"])
def test_duplicate_conditions_rejected(reports_api, path, name):
    q = list(PARAMS.items()) + [(name, "one"), (name, "two")]
    assert reports_api[0].get(path, params=q).status_code == 422


@pytest.mark.parametrize("path", ENDPOINTS)
def test_366_days_future_and_367_rejected(reports_api, path):
    client, repo = reports_api
    r = get(client, path, start_date="2024-03-01", end_date="2025-03-01")
    assert r.status_code == 200 and r.json()["amount_yen"] == 0
    assert len(repo.queries) == 366
    if path.endswith("sales"):
        assert len(r.json()["rows"]) == 366
    r = get(client, path, start_date="2024-03-01", end_date="2025-03-02")
    assert r.status_code == 422 and r.json()["error"]["code"] == "PERIOD_TOO_LONG"
    r = get(client, path, start_date="2028-01-01", end_date="2028-01-01")
    assert r.status_code == 200 and r.json()["sale_count"] == 0


@pytest.mark.parametrize(
    "start,end,buckets",
    [
        ("0001-01-01", "0001-01-01", ["0001-01"]),
        ("9999-12-30", "9999-12-30", ["9999-12"]),
        ("2025-12-31", "2026-01-01", ["2025-12", "2026-01"]),
    ],
)
def test_month_keys_at_calendar_boundaries(reports_api, start, end, buckets):
    r = get(reports_api[0], start_date=start, end_date=end, group_by="month")
    assert r.status_code == 200
    assert [row["bucket"] for row in r.json()["rows"]] == buckets


def test_paginated_and_empty_pages_continue_until_last_key_absent(reports_api):
    client, repo = reports_api
    for n in range(1, 6):
        insert(repo, n, "2026-11-01")
    repo.page_cap = 1
    repo.empty_first = True
    r = get(client)
    assert r.status_code == 200 and r.json()["amount_yen"] == 5 * 1430
    assert r.json()["sale_count"] == 5
    assert len(repo.queries) == 9


@pytest.mark.parametrize(
    "constant,limit,code",
    [
        ("QUERY_BUDGET", 1, "QUERY_BUDGET_EXCEEDED"),
        ("SALE_BUDGET", 1, "REPORT_BUDGET_EXCEEDED"),
        ("PRODUCT_BUDGET", 1, "REPORT_BUDGET_EXCEEDED"),
    ],
)
def test_budget_errors_never_return_partial_totals(reports_api, constant, limit, code):
    client, repo = reports_api
    fixture(repo)
    with patch("sales_manager_api.reports." + constant, limit):
        r = get(client, ENDPOINTS[1])
    assert r.status_code == 503 and r.headers["retry-after"] == "1"
    assert r.json()["error"]["code"] == code
    assert "rows" not in r.json() and "amount_yen" not in r.json()


def test_exact_query_and_sale_budgets_allow_complete_result(reports_api):
    client, repo = reports_api
    insert(repo, 1, "2026-11-01", [(TEA, 0, 1)])
    with (
        patch("sales_manager_api.reports.QUERY_BUDGET", 1),
        patch("sales_manager_api.reports.SALE_BUDGET", 1),
        patch("sales_manager_api.reports.PRODUCT_BUDGET", 1),
    ):
        r = get(client, ENDPOINTS[1], start_date="2026-11-01", end_date="2026-11-01")
    assert r.status_code == 200 and r.json()["sale_count"] == 1


def test_safe_integer_boundary_and_overflow_are_exact():
    c = Counter()
    c.add(MAX_REPORT_VALUE, MAX_REPORT_VALUE, MAX_REPORT_VALUE)
    assert c.public() == {
        "amount_yen": MAX_REPORT_VALUE,
        "quantity": MAX_REPORT_VALUE,
        "sale_count": MAX_REPORT_VALUE,
    }
    for args in [(1, 0, 0), (0, 1, 0), (0, 0, 1)]:
        with pytest.raises(ApplicationError) as e:
            c.add(*args)
        assert e.value.status_code == 422 and e.value.code == "REPORT_LIMIT_EXCEEDED"
    assert c.amount_yen == MAX_REPORT_VALUE
    with pytest.raises(ValueError):
        ReportTotals(amount_yen=True)


def test_counter_limit_http_error_is_not_partial(reports_api):
    client, repo = reports_api
    fixture(repo)
    with patch("sales_manager_api.reports.MAX_REPORT_VALUE", 1000):
        r = get(client)
    assert r.status_code == 422 and r.json()["error"]["code"] == "REPORT_LIMIT_EXCEEDED"
    assert "rows" not in r.json()


@pytest.mark.parametrize(
    "broken", ["total", "quantity", "date", "key", "line_no", "line_id"]
)
def test_corrupt_stored_sale_fails_closed(reports_api, broken):
    client, repo = reports_api
    sale = insert(repo, 1, "2026-11-01")
    key = repo.key("DAY#2026-11-01", "SALE#" + sale["id"])
    item = repo.items[(key["PK"], key["SK"])]
    if broken == "total":
        item["total_amount_yen"] = 1
    if broken == "quantity":
        item["lines"][0]["quantity"] = True
    if broken == "date":
        item["sale_date"] = "2026-11-02"
    if broken == "key":
        item["id"] = str(UUID(int=2))
    if broken == "line_no":
        item["lines"][0]["line_no"] = 2
    if broken == "line_id":
        item["lines"][0]["line_id"] = item["lines"][1]["line_id"]
    r = get(client)
    assert (
        r.status_code == 503 and r.json()["error"]["code"] == "TEMPORARILY_UNAVAILABLE"
    )
    assert "保存時の名称" not in r.text


def test_same_sale_seen_after_date_move_is_not_double_counted(reports_api):
    client, repo = reports_api
    sale = insert(repo, 1, "2026-10-30")
    key = repo.key("DAY#2026-11-01", "SALE#" + sale["id"])
    repo.items[(key["PK"], key["SK"])] = {**key, **sale, "sale_date": "2026-11-01"}
    r = get(client)
    assert r.status_code == 503 and r.json()["error"]["code"] == "REPORT_CHANGED"
    assert "amount_yen" not in r.json()


def test_other_store_and_sdk_failures_do_not_leak(reports_api):
    client, repo = reports_api
    other = ReadMemoryRepository("other")
    insert(other, 1, "2026-11-01")
    repo.items.update(other.items)
    assert get(client).json()["sale_count"] == 0
    with patch.object(repo, "query_page", side_effect=StorageError("PRIVATE_MARKER")):
        r = get(client)
    assert r.status_code == 503 and "PRIVATE_MARKER" not in r.text


@pytest.mark.parametrize("path", ENDPOINTS)
def test_aws_mode_refused_before_sdk_generation(path):
    app = create_app(Settings(APP_ENV="aws", AWS_REGION="ap-northeast-1"))
    with (
        patch("sales_manager_api.sale_routes.dynamodb_client") as sdk,
        TestClient(app) as client,
    ):
        r = get(client, path)
    assert r.status_code == 503 and sdk.call_count == 0


def test_report_query_does_not_allow_client_status():
    with pytest.raises(ApplicationError):
        ReportQuery.parse({**PARAMS, "group_by": "day", "status": "all"}, temporal=True)
    assert ReportQuery.parse(
        {**PARAMS, "group_by": "day"}, temporal=True
    ).start == date(2026, 10, 30)
