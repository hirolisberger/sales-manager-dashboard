"""Reports through real Uvicorn and MiniStack; isolated data and no shared reset."""

import argparse
import json
import os
import socket
import subprocess
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import ProxyHandler, Request, build_opener
from uuid import UUID, uuid4

import yaml
from jsonschema import Draft202012Validator, FormatChecker
from sales_manager_api.aws import dynamodb_client
from sales_manager_api.bootstrap import ensure_table
from sales_manager_api.settings import Settings

ROOT = Path(__file__).resolve().parents[1]
HTTP = build_opener(ProxyHandler({}))
PARAMS = "start_date=2025-12-31&end_date=2026-01-03"


def request(base, path, method="GET", body=None, etag=None):
    headers = {"Accept": "application/json"}
    if body is not None:
        headers.update(
            {"Content-Type": "application/json", "Idempotency-Key": str(uuid4())}
        )
    if etag:
        headers["If-Match"] = etag
    req = Request(
        base + path,
        method=method,
        headers=headers,
        data=json.dumps(body).encode() if body is not None else None,
    )
    try:
        response = HTTP.open(req, timeout=30)
    except HTTPError as error:
        response = error
    with response:
        return response.status, response.headers, json.load(response)


def write(base, path, body, *, method="POST", version=None):
    status, _, value = request(
        base, path, method, body, f'"v{version}"' if version else None
    )
    assert status == (
        201 if method == "POST" and not path.endswith("/cancel") else 200
    ), value
    return value


def seed(base):
    coffee, tea = [
        write(
            base,
            "/products",
            {"code": code, "name": name, "default_unit_price_yen": price},
        )
        for code, name, price in [
            ("DAY15-COFFEE", "コーヒー", 550),
            ("DAY15-TEA", "紅茶", 330),
        ]
    ]

    def sale(day, lines):
        return write(
            base,
            "/sales",
            {
                "sale_date": day,
                "lines": [
                    {"product_id": p["id"], "unit_price_yen": price, "quantity": qty}
                    for p, price, qty in lines
                ],
            },
        )

    s1 = sale("2025-12-31", [(coffee, 550, 2), (tea, 330, 1)])
    s2 = sale("2026-01-01", [(tea, 330, 2)])
    s3 = sale("2026-01-02", [(coffee, 550, 1)])
    zero = sale("2026-01-03", [(coffee, 0, 1)])
    sale("2025-12-30", [(coffee, 550, 1)])
    sale("2026-01-04", [(tea, 330, 1)])
    return coffee, tea, s1, s2, s3, zero


def correct_and_cancel(base, s1, s2):
    corrected = write(
        base,
        "/sales/" + s1["id"],
        {
            "sale_date": s1["sale_date"],
            "lines": [
                {
                    "line_id": line["line_id"],
                    "product_id": line["product_id"],
                    "unit_price_yen": line["unit_price_yen"],
                    "quantity": 1,
                }
                for line in s1["lines"]
            ],
            "reason": "数量の訂正",
        },
        method="PATCH",
        version=1,
    )
    cancelled = write(
        base, "/sales/" + s2["id"] + "/cancel", {"reason": "誤登録"}, version=1
    )
    return corrected, cancelled


def verify(*, prepare_review=False):
    out = ROOT / ".cache/day15-live"
    out.mkdir(parents=True, exist_ok=True)
    if not prepare_review:
        (out / "result.json").unlink(missing_ok=True)
    table = (
        "sales-manager-test-day15-review"
        if prepare_review
        else "sales-manager-test-day15-" + uuid4().hex[:12]
    )
    settings = Settings(
        APP_ENV="test",
        DYNAMODB_TABLE=table,
        STORE_ID="demo",
        AWS_REGION="ap-northeast-1",
        AWS_ENDPOINT_URL="http://127.0.0.1:4566",
    )
    sdk = dynamodb_client(settings)
    api, created = None, False
    checks = []
    try:
        created = ensure_table(sdk, settings)
        if not created:
            if prepare_review:
                return {
                    "table": table,
                    "prepared": False,
                    "message": "既存の確認用テーブルを保持しました。再投入はしません。",
                }
            raise RuntimeError("Unexpected existing temporary verification table")
        with socket.socket() as bound:
            bound.bind(("127.0.0.1", 0))
            port = bound.getsockname()[1]
        base = f"http://127.0.0.1:{port}"
        env = {
            **os.environ,
            "APP_ENV": "test",
            "DYNAMODB_TABLE": table,
            "STORE_ID": "demo",
            "AWS_REGION": "ap-northeast-1",
            "AWS_ENDPOINT_URL": "http://127.0.0.1:4566",
        }
        spec = yaml.safe_load((ROOT / "docs/contracts/openapi.yaml").read_text())
        validators = {
            name: Draft202012Validator(
                {
                    "components": spec["components"],
                    "$ref": "#/components/schemas/" + name,
                },
                format_checker=FormatChecker(),
            )
            for name in ["SalesReport", "ProductReport", "Error"]
        }
        with (out / ("prepare-api.log" if prepare_review else "api.log")).open(
            "w"
        ) as log:
            api = subprocess.Popen(
                [
                    str(ROOT / "apps/api/.venv/bin/sales-manager-api"),
                    "--env-file",
                    "apps/api/.env.example",
                    "--port",
                    str(port),
                ],
                cwd=ROOT,
                env=env,
                stdout=log,
                stderr=subprocess.STDOUT,
            )
            deadline = time.monotonic() + 30
            while time.monotonic() < deadline:
                if api.poll() is not None:
                    raise RuntimeError(
                        "Verification API exited; inspect .cache/day15-live"
                    )
                try:
                    if request(base, "/health")[0] == 200:
                        break
                except URLError, TimeoutError, ConnectionError:
                    pass
                time.sleep(0.1)
            else:
                raise RuntimeError("Verification API startup timed out")

            def report(kind="sales", group="day", product=None, params=PARAMS):
                path = "/reports/" + kind + "?" + params
                if kind == "sales":
                    path += "&group_by=" + group
                if product:
                    path += "&product_id=" + product
                status, headers, value = request(base, path)
                assert status == 200, value
                validators[
                    "SalesReport" if kind == "sales" else "ProductReport"
                ].validate(value)
                assert UUID(headers["x-request-id"]).version == 4
                assert headers["cache-control"] == "no-store"
                return value

            empty = report()
            assert empty["amount_yen"] == empty["quantity"] == empty["sale_count"] == 0
            assert len(empty["rows"]) == 4
            assert report("products")["rows"] == []
            checks.append("empty_daily_zero_fill_and_product_empty_success")
            coffee, tea, s1, s2, s3, zero = seed(base)
            daily, monthly, products = (
                report(),
                report(group="month"),
                report("products"),
            )
            for body in [daily, monthly, products]:
                assert (body["amount_yen"], body["quantity"], body["sale_count"]) == (
                    2640,
                    7,
                    4,
                )
            assert [row["bucket"] for row in monthly["rows"]] == ["2025-12", "2026-01"]
            assert [row["amount_yen"] for row in monthly["rows"]] == [1430, 1210]
            assert [row["amount_yen"] for row in daily["rows"]] == [1430, 660, 550, 0]
            assert daily["rows"][3]["sale_count"] == 1
            assert sum(row["sale_count"] for row in products["rows"]) == 5
            checks.append(
                "inclusive_cross_year_day_month_product_totals_and_zero_price"
            )
            filtered = report(product=tea["id"])
            assert (
                filtered["amount_yen"],
                filtered["quantity"],
                filtered["sale_count"],
            ) == (990, 3, 2)
            assert report("products", product=str(uuid4()))["rows"] == []
            checks.append("matching_lines_only_and_unknown_product_zero")
            corrected, cancelled = correct_and_cancel(base, s1, s2)
            for body in [report(), report(group="month"), report("products")]:
                assert (body["amount_yen"], body["quantity"], body["sale_count"]) == (
                    1430,
                    4,
                    3,
                )
            checks.append(
                "correction_latest_only_and_cancelled_excluded_without_history_sum"
            )
            final = {
                "table": table,
                "prepared": True,
                "start_date": "2025-12-31",
                "end_date": "2026-01-03",
                "coffee_id": coffee["id"],
                "tea_id": tea["id"],
                "sale_ids": [s1["id"], s2["id"], s3["id"], zero["id"]],
                "expected": {"amount_yen": 1430, "quantity": 4, "sale_count": 3},
            }
            if not prepare_review:
                write(
                    base,
                    "/products/" + coffee["id"],
                    {"name": "改名・無効化後", "is_active": False},
                    method="PATCH",
                    version=1,
                )
                assert report()["amount_yen"] == 1430
                assert report("products", product=coffee["id"])["amount_yen"] == 1100
                checks.append(
                    "historical_product_ids_survive_master_rename_and_disable"
                )
                moved = write(
                    base,
                    "/sales/" + s3["id"],
                    {
                        "sale_date": "2025-12-30",
                        "lines": [
                            {
                                "line_id": line["line_id"],
                                "product_id": line["product_id"],
                                "unit_price_yen": line["unit_price_yen"],
                                "quantity": line["quantity"],
                            }
                            for line in s3["lines"]
                        ],
                        "reason": "計上日訂正",
                    },
                    method="PATCH",
                    version=1,
                )
                assert moved["version"] == 2
                assert report()["amount_yen"] == 880
                assert report()["rows"][2]["sale_count"] == 0
                checks.append("date_move_removes_old_day_copy_from_report")
                for _ in range(101):
                    write(
                        base,
                        "/sales",
                        {
                            "sale_date": "2025-12-01",
                            "lines": [
                                {
                                    "product_id": tea["id"],
                                    "unit_price_yen": 1,
                                    "quantity": 1,
                                }
                            ],
                        },
                    )
                paged = report(params="start_date=2025-12-01&end_date=2025-12-01")
                assert (
                    paged["amount_yen"],
                    paged["sale_count"],
                    paged["quantity"],
                ) == (101, 101, 101)
                checks.append("over_100_sales_follow_dynamodb_internal_pages")
                repeat = write(
                    base,
                    "/sales",
                    {
                        "sale_date": "2025-12-02",
                        "lines": [
                            {
                                "product_id": tea["id"],
                                "unit_price_yen": 330,
                                "quantity": q,
                            }
                            for q in [1, 2]
                        ],
                    },
                )
                repeated = report(
                    "products", params="start_date=2025-12-02&end_date=2025-12-02"
                )
                assert repeat["total_amount_yen"] == repeated["amount_yen"] == 990
                assert repeated["rows"][0]["sale_count"] == repeated["sale_count"] == 1
                checks.append("same_sku_multiple_lines_count_one_sale")
                errors = [
                    ("/reports/sales?" + PARAMS, "VALIDATION_ERROR"),
                    (
                        "/reports/sales?" + PARAMS + "&group_by=day&status=all",
                        "VALIDATION_ERROR",
                    ),
                    ("/reports/products?" + PARAMS + "&cursor=bad", "VALIDATION_ERROR"),
                    (
                        "/reports/sales?start_date=2024-01-01&end_date=2025-01-01&group_by=month",
                        "PERIOD_TOO_LONG",
                    ),
                    (
                        "/reports/sales?" + PARAMS + "&group_by=day&group_by=month",
                        "VALIDATION_ERROR",
                    ),
                ]
                for path, code in errors:
                    status, _, body = request(base, path)
                    assert status == 422 and body["error"]["code"] == code
                    validators["Error"].validate(body)
                checks.append(
                    "required_group_period_unknown_duplicate_parameters_and_error_schema"
                )
                yearly = report(params="start_date=2024-03-01&end_date=2025-03-01")
                assert len(yearly["rows"]) == 366 and yearly["amount_yen"] == 0
                checks.append("366_day_empty_report_completes_and_zero_fills")
                final = {
                    "check_count": len(checks),
                    "checks": checks,
                    "real_uvicorn_http": True,
                    "real_ministack": True,
                }
    finally:
        if api is not None and api.poll() is None:
            api.terminate()
            try:
                api.wait(timeout=10)
            except subprocess.TimeoutExpired:
                api.kill()
                api.wait(timeout=5)
        try:
            if created and not prepare_review:
                sdk.delete_table(TableName=table)
        finally:
            sdk.close()
    if prepare_review:
        final["temporary_api_stopped"] = True
        (ROOT / ".cache/day15-review-fixtures.json").write_text(
            json.dumps(final, ensure_ascii=False, indent=2) + "\n"
        )
    else:
        final.update(temporary_api_stopped=True, temporary_table_deleted=True)
        (out / "result.json").write_text(json.dumps(final, indent=2) + "\n")
    return final


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--prepare-review",
        action="store_true",
        help="Create review fixtures once and keep the table; stop the temporary API",
    )
    print(
        json.dumps(
            verify(prepare_review=parser.parse_args().prepare_review),
            ensure_ascii=False,
            indent=2,
        )
    )
