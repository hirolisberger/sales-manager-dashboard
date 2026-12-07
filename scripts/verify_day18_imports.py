"""CSV imports against disposable MiniStack data, or retained review products."""

import argparse
import json
import os
import subprocess
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request
from uuid import uuid4

import yaml
from jsonschema import Draft202012Validator, FormatChecker
from sales_manager_api.aws import dynamodb_client
from sales_manager_api.bootstrap import ensure_table
from sales_manager_api.repository import DynamoRepository
from sales_manager_api.settings import Settings
from verify_day11_live import HTTP, port, stop, wait_server
from verify_day15_reports import request, write

ROOT = Path(__file__).resolve().parents[1]


def validate(name, value):
    spec = yaml.safe_load((ROOT / "docs/contracts/openapi.yaml").read_text())
    Draft202012Validator(
        {"$ref": "#/components/schemas/" + name, **spec}, format_checker=FormatChecker()
    ).validate(value)


def post(base, path, body, key=None):
    headers = {"Content-Type": "application/json"}
    if key:
        headers["Idempotency-Key"] = key
    req = Request(base + path, data=json.dumps(body).encode(), headers=headers)
    try:
        response = HTTP.open(req, timeout=30)
    except HTTPError as error:
        response = error
    with response:
        return response.status, response.headers, json.load(response)


def seed(base):
    return [
        write(
            base,
            "/products",
            {"code": code, "name": name, "default_unit_price_yen": price},
        )
        for code, name, price in [("COFFEE", "コーヒー", 550), ("TEA", "紅茶", 330)]
    ]


def verify(*, prepare_review=False):
    out = ROOT / ".cache/day18-imports"
    out.mkdir(parents=True, exist_ok=True)
    if not prepare_review:
        (out / "result.json").unlink(missing_ok=True)
    table = "sales-manager-test-day18-" + (
        "review" if prepare_review else uuid4().hex[:12]
    )
    settings = Settings(
        APP_ENV="test",
        STORE_ID="demo",
        DYNAMODB_TABLE=table,
        AWS_ENDPOINT_URL="http://127.0.0.1:4566",
        AWS_REGION="ap-northeast-1",
    )
    sdk = dynamodb_client(settings)
    api, created = None, False
    base = f"http://127.0.0.1:{port()}"
    checks = []
    try:
        created = ensure_table(sdk, settings)
        if not created:
            if prepare_review:
                return {
                    "table": table,
                    "prepared": False,
                    "message": "既存の確認データを保持しました。再投入しません。",
                }
            raise RuntimeError("Unexpected existing table")
        env = {
            **os.environ,
            "APP_ENV": "test",
            "STORE_ID": "demo",
            "DYNAMODB_TABLE": table,
            "AWS_ENDPOINT_URL": "http://127.0.0.1:4566",
            "AWS_REGION": "ap-northeast-1",
        }
        with (out / ("prepare-api.log" if prepare_review else "api.log")).open(
            "w"
        ) as log:

            def start():
                return subprocess.Popen(
                    [
                        str(ROOT / "apps/api/.venv/bin/sales-manager-api"),
                        "--env-file",
                        "apps/api/.env.example",
                        "--port",
                        base.rsplit(":", 1)[1],
                    ],
                    cwd=ROOT,
                    env=env,
                    stdout=log,
                    stderr=subprocess.STDOUT,
                )

            api = start()
            wait_server(api, base + "/health")
            coffee, tea = seed(base)
            if prepare_review:
                return {
                    "table": table,
                    "prepared": True,
                    "products": 2,
                    "sales": 0,
                    "message": "取込元ID SAMPLE-001/002は未使用です。",
                }
            repo = DynamoRepository(sdk, table, "demo")
            text = (
                (ROOT / "apps/web/public/sales-import-template.csv")
                .read_bytes()
                .decode("utf-8")
            )

            def preview(csv_text):
                status, _, value = post(
                    base, "/imports/sales/preview", {"csv_text": csv_text}
                )
                assert status == 200, value
                validate("ImportPreview", value)
                return value

            p = preview(text)
            assert (
                p["valid"]
                and p["amount_yen"] == 1980
                and p["quantity"] == 4
                and p["row_count"] == 3
            )
            assert repo.get(repo.key("CSV_IMPORT_IDS", "EXTERNAL#SAMPLE-001")) is None
            checks.append("read_only_preview_template_two_sales_three_lines_1980")
            bad = text.replace('"330","1"', '"330.5","1"')
            error = preview(bad)
            assert not error["valid"] and any(
                e["row"] == 3 and e["column"] == "unit_price_yen"
                for e in error["errors"]
            )
            status, _, _ = post(
                base,
                "/imports/sales",
                {"csv_text": bad, "preview_hash": "0" * 64},
                str(uuid4()),
            )
            assert (
                status == 422
                and repo.get(repo.key("CSV_IMPORT_IDS", "EXTERNAL#SAMPLE-001")) is None
            )
            checks.append("invalid_mixed_rows_422_and_zero_sales_saved")
            body = {"csv_text": text, "preview_hash": p["preview_hash"]}
            key = str(uuid4())
            status, headers, saved = post(base, "/imports/sales", body, key)
            assert status == 201 and headers["Idempotency-Replayed"] == "false", saved
            validate("ImportResult", saved)
            assert saved["created_sale_count"] == 2 and saved["amount_yen"] == 1980
            for item in saved["items"]:
                status, _, sale = request(base, "/sales/" + item["sale_id"])
                assert (
                    status == 200
                    and sale["version"] == 1
                    and sale["status"] == "confirmed"
                )
                status, _, history = request(
                    base, "/sales/" + item["sale_id"] + "/revisions"
                )
                assert (
                    status == 200
                    and len(history["items"]) == 1
                    and history["items"][0]["operation"] == "created"
                )
            report = request(
                base,
                "/reports/sales?start_date=2026-01-01&end_date=2026-01-02&group_by=day",
            )[2]
            assert report["amount_yen"] == 1980 and report["sale_count"] == 2
            checks.append("atomic_sales_history_day_index_receipt_and_report")
            stop(api)
            api = start()
            wait_server(api, base + "/health")
            status, headers, replay = post(base, "/imports/sales", body, key)
            assert (
                status == 201
                and replay == saved
                and headers["Idempotency-Replayed"] == "true"
            )
            checks.append("same_key_original_receipt_after_api_restart")
            variant = text.removeprefix("\ufeff").replace("\r\n", "\n")
            duplicate = preview(variant)
            assert (
                duplicate["duplicate_sale_count"] == 2 and duplicate["amount_yen"] == 0
            )
            status, _, again = post(
                base,
                "/imports/sales",
                {"csv_text": variant, "preview_hash": duplicate["preview_hash"]},
                str(uuid4()),
            )
            assert status == 201 and again["created_sale_count"] == 0
            assert [i["sale_id"] for i in again["items"]] == [
                i["sale_id"] for i in saved["items"]
            ]
            checks.append(
                "different_key_bom_newline_variant_deduplicates_permanent_external_ids"
            )
            conflict = preview(text.replace('"550","2"', '"550","3"'))
            assert (
                not conflict["valid"]
                and conflict["errors"][0]["code"] == "EXTERNAL_ID_CONFLICT"
            )
            checks.append("same_external_id_changed_business_input_rejected")
            write(
                base,
                "/sales/" + saved["items"][0]["sale_id"] + "/cancel",
                {"reason": "取込後の取消"},
                version=1,
            )
            remaining = request(base, "/sales/" + saved["items"][1]["sale_id"])[2]
            corrected = write(
                base,
                "/sales/" + remaining["id"],
                {
                    "sale_date": remaining["sale_date"],
                    "lines": [
                        {
                            "line_id": line["line_id"],
                            "product_id": line["product_id"],
                            "unit_price_yen": line["unit_price_yen"],
                            "quantity": 2,
                        }
                        for line in remaining["lines"]
                    ],
                    "reason": "取込後の数量訂正",
                },
                method="PATCH",
                version=1,
            )
            assert corrected["version"] == 2 and corrected["total_amount_yen"] == 1100
            write(
                base,
                "/products/" + coffee["id"],
                {"is_active": False},
                method="PATCH",
                version=1,
            )
            assert preview(text)["duplicate_sale_count"] == 2
            assert post(base, "/imports/sales", body, key)[2] == saved
            checks.append(
                "corrected_cancelled_sales_inactive_product_no_overwrite_or_resurrection_and_original_retry"
            )
            fresh = text.replace("SAMPLE-", "FRESH-")
            assert not preview(fresh)["valid"]
            write(
                base,
                "/products/" + coffee["id"],
                {"is_active": True},
                method="PATCH",
                version=2,
            )
            fresh_preview = preview(fresh)
            write(
                base,
                "/products/" + tea["id"],
                {"name": "変更後の紅茶"},
                method="PATCH",
                version=1,
            )
            status, _, error = post(
                base,
                "/imports/sales",
                {"csv_text": fresh, "preview_hash": fresh_preview["preview_hash"]},
                str(uuid4()),
            )
            assert status == 409 and error["error"]["code"] == "PREVIEW_CHANGED"
            assert repo.get(repo.key("CSV_IMPORT_IDS", "EXTERNAL#FRESH-001")) is None
            checks.append("stale_preview_product_change_rejected_without_partial_write")
            for i in range(20):
                write(
                    base,
                    "/products",
                    {
                        "code": f"MAX{i}",
                        "name": "架空商品",
                        "default_unit_price_yen": 1,
                    },
                )
            maximum = (
                "external_sale_id,sale_date,product_code,unit_price_yen,quantity\n"
                + "\n".join(f"MAX-{i // 4},2026-01-01,MAX{i},1,1" for i in range(20))
            )
            p = preview(maximum)
            assert p["valid"] and p["sale_count"] == 5
            status, _, result = post(
                base,
                "/imports/sales",
                {"csv_text": maximum, "preview_hash": p["preview_hash"]},
                str(uuid4()),
            )
            assert (
                status == 201
                and result["created_sale_count"] == 5
                and result["row_count"] == 20
            )
            checks.append("maximum_twenty_products_five_sales_41_action_transaction")
        result = {
            "check_count": len(checks),
            "checks": checks,
            "temporary_api_stopped": True,
            "temporary_table_deleted": True,
            "real_aws": False,
        }
        (out / "result.json").write_text(
            json.dumps(result, ensure_ascii=False, indent=2) + "\n"
        )
        return result
    finally:
        stop(api)
        if created and not prepare_review:
            sdk.delete_table(TableName=table)
            sdk.get_waiter("table_not_exists").wait(
                TableName=table, WaiterConfig={"Delay": 1, "MaxAttempts": 30}
            )
        sdk.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--prepare-review", action="store_true")
    print(
        json.dumps(
            verify(prepare_review=parser.parse_args().prepare_review),
            ensure_ascii=False,
            indent=2,
        )
    )
