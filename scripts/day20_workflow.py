"""HTTP integration checks with real authentication and isolated MiniStack data."""

import csv
import hashlib
import io
from urllib.parse import urlencode
from uuid import uuid4

from verify_day19_auth import call as http_call


def verify_api(base, credentials, *, call=http_call):
    checks = []
    assert call(base, "/products")[0] == 401
    status, _, login = call(base, "/auth/login", credentials)
    assert status == 200
    token, actor = login["access_token"], login["actor_id"]

    def request(path, body=None, *, status=200, **kwargs):
        code, headers, value = call(base, path, body, token=token, **kwargs)
        assert code == status, (path, code, status)
        assert headers["Cache-Control"] == "no-store"
        return value

    products = []
    for code, name, price in [
        ("FLOW-COFFEE", "確認コーヒー", 550),
        ("FLOW-TEA", "確認紅茶", 330),
    ]:
        products.append(
            request(
                "/products",
                {"code": code, "name": name, "default_unit_price_yen": price},
                status=201,
            )
        )
    coffee, tea = products
    checks.append("real_cognito_login_and_two_products_created_via_http")

    def line(product, quantity, price=None):
        return {
            "product_id": product["id"],
            "unit_price_yen": product["default_unit_price_yen"]
            if price is None
            else price,
            "quantity": quantity,
        }

    body = {"sale_date": "2025-01-01", "lines": [line(coffee, 2), line(tea, 1)]}
    key = str(uuid4())
    first = request("/sales", body, status=201, key=key)
    second = request(
        "/sales", {"sale_date": "2025-01-01", "lines": [line(tea, 2)]}, status=201
    )
    third = request(
        "/sales", {"sale_date": "2025-01-02", "lines": [line(coffee, 1)]}, status=201
    )
    criteria = {"start_date": "2025-01-01", "end_date": "2025-01-31"}

    def report(group="day", **filters):
        return request(
            "/reports/sales?" + urlencode({**criteria, "group_by": group, **filters})
        )

    assert report()["amount_yen"] == 2640
    assert request("/sales", body, status=201, key=key) == first
    request("/sales", {**body, "sale_date": "2025-01-02"}, status=409, key=key)
    assert report()["sale_count"] == 3
    checks.append("2640_yen_registration_replay_and_changed_body_conflict")

    amended = request(
        "/sales/" + first["id"],
        {
            "sale_date": "2025-01-01",
            "lines": [line(coffee, 1), line(tea, 1)],
            "reason": "数量の訂正",
        },
        method="PATCH",
        version=1,
    )
    assert amended["total_amount_yen"] == 880 and amended["version"] == 2
    assert report()["amount_yen"] == 2090
    stale = request(
        "/sales/" + first["id"],
        {"sale_date": "2025-01-01", "lines": [line(coffee, 3)], "reason": "古い画面"},
        method="PATCH",
        version=1,
        status=412,
    )
    assert stale["error"]["code"] == "VERSION_CONFLICT"
    request(
        "/sales/" + second["id"] + "/cancel", {"reason": "重複取引の取消"}, version=1
    )
    assert report()["amount_yen"] == 1430
    request(
        "/sales/" + second["id"] + "/cancel",
        {"reason": "再取消"},
        version=2,
        status=409,
    )
    checks.append("correction_2090_cancellation_1430_and_stale_write_rejected")

    request(
        "/products/" + coffee["id"],
        {"name": "新名称", "default_unit_price_yen": 600, "is_active": False},
        method="PATCH",
        version=1,
    )
    saved = request("/sales/" + first["id"])
    assert saved["lines"][0]["unit_price_yen"] == 550
    assert saved["lines"][0]["product_name"] == "確認コーヒー"
    assert report()["amount_yen"] == 1430
    request(
        "/sales",
        {"sale_date": "2025-01-02", "lines": [line(tea, 1), line(coffee, 1)]},
        status=409,
    )
    assert report()["sale_count"] == 2
    checks.append(
        "master_change_preserves_snapshot_and_invalid_mixed_sale_saves_nothing"
    )

    # Page through one item at a time; never compare a random UUID order to a fixture.
    found, cursor = [], None
    for _ in range(10):
        query = {**criteria, "limit": 1, "status": "all"}
        if cursor:
            query["cursor"] = cursor
        page = request("/sales?" + urlencode(query))
        found.extend(item["id"] for item in page["items"])
        cursor = page["next_cursor"]
        if not cursor:
            break
    assert not cursor and len(found) == len(set(found)) == 3
    assert set(found) == {first["id"], second["id"], third["id"]}
    assert report(product_id=tea["id"])["amount_yen"] == 330
    # Day 1 acceptance example. Two sales, three items, two product groups.
    daily = report()
    assert [
        (r["bucket"], r["amount_yen"]) for r in daily["rows"] if r["sale_count"]
    ] == [
        ("2025-01-01", 880),
        ("2025-01-02", 550),
    ]
    monthly = report("month")
    assert monthly["rows"] == [
        {"bucket": "2025-01", "amount_yen": 1430, "quantity": 3, "sale_count": 2}
    ]
    products_report = request("/reports/products?" + urlencode(criteria))
    for totals in (daily, monthly, products_report):
        assert (totals["amount_yen"], totals["sale_count"], totals["quantity"]) == (
            1430,
            2,
            3,
        )
    assert len(products_report["rows"]) == 2
    assert {
        row["product_id"]: (row["amount_yen"], row["quantity"], row["sale_count"])
        for row in products_report["rows"]
    } == {coffee["id"]: (1100, 2, 2), tea["id"]: (330, 1, 1)}
    history = request("/sales/" + first["id"] + "/revisions")["items"]
    assert [r["operation"] for r in history] == ["created", "corrected"]
    assert all(r["actor_id"] == actor for r in history)
    checks.append("pagination_without_duplicates_product_month_totals_and_audit_actor")

    request(
        "/sales/" + third["id"],
        {
            "sale_date": "2025-02-01",
            "lines": [{**line(coffee, 1), "line_id": third["lines"][0]["line_id"]}],
            "reason": "計上月の訂正",
        },
        method="PATCH",
        version=1,
    )
    assert report()["amount_yen"] == 880
    feb = request(
        "/reports/sales?start_date=2025-02-01&end_date=2025-02-01&group_by=day"
    )
    assert feb["amount_yen"] == 550
    request(
        "/sales/" + third["id"],
        {
            "sale_date": "2025-01-02",
            "lines": [{**line(coffee, 1), "line_id": third["lines"][0]["line_id"]}],
            "reason": "計上日を戻す",
        },
        method="PATCH",
        version=2,
    )
    for date in ["2024-12-31", "2025-02-01"]:
        request("/sales", {"sale_date": date, "lines": [line(tea, 1, 99)]}, status=201)
    assert report()["amount_yen"] == 1430
    checks.append("accounting_month_move_and_both_outside_period_boundaries")

    job = request("/exports/sales", criteria, status=201)
    data = request(job["download_url"])
    assert data.startswith(b"\xef\xbb\xbf") and b"\r\n" in data
    assert len(data) == job["byte_size"]
    assert hashlib.sha256(data).hexdigest() == job["sha256"]
    rows = list(csv.DictReader(io.StringIO(data.decode("utf-8-sig"))))
    assert len(rows) == job["row_count"] == 3
    assert {(r["sale_id"], r["product_id"]) for r in rows} == {
        (first["id"], coffee["id"]),
        (first["id"], tea["id"]),
        (third["id"], coffee["id"]),
    }
    assert (
        sum(int(r["line_amount_yen"]) for r in rows)
        == job["amount_yen"]
        == report()["amount_yen"]
        == 1430
    )
    assert sum(int(r["quantity"]) for r in rows) == job["quantity"] == 3
    for product in products_report["rows"]:
        matching = [r for r in rows if r["product_id"] == product["product_id"]]
        assert sum(int(r["line_amount_yen"]) for r in matching) == product["amount_yen"]
        assert sum(int(r["quantity"]) for r in matching) == product["quantity"]
        assert len({r["sale_id"] for r in matching}) == product["sale_count"]
    checks.append("s3_download_bom_sha256_size_three_rows_and_dashboard_equal_1430")

    text = (
        "external_sale_id,sale_date,product_code,unit_price_yen,quantity\n"
        "FLOW-IMPORT,2025-01-03,FLOW-TEA,330,2\n"
    )
    preview = request("/imports/sales/preview", {"csv_text": text})
    assert preview["valid"] and preview["amount_yen"] == 660
    imported = request(
        "/imports/sales",
        {"csv_text": text, "preview_hash": preview["preview_hash"]},
        status=201,
    )
    assert imported["created_sale_count"] == 1
    again = request("/imports/sales/preview", {"csv_text": text})
    assert again["duplicate_sale_count"] == 1 and again["amount_yen"] == 0
    repeated = request(
        "/imports/sales",
        {"csv_text": text, "preview_hash": again["preview_hash"]},
        status=201,
    )
    assert repeated["created_sale_count"] == 0 and report()["amount_yen"] == 2090
    checks.append("csv_import_preview_commit_and_new_key_duplicate_adds_zero")
    return checks
