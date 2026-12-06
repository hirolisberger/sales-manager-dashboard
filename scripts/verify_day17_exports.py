"""Real local API/S3 CSV verification, or one-time retained review fixtures."""

import argparse
import csv
import hashlib
import io
import json
import os
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.error import HTTPError
from uuid import UUID, uuid4

import yaml
from jsonschema import Draft202012Validator, FormatChecker
from sales_manager_api.aws import dynamodb_client, s3_client
from sales_manager_api.bootstrap import ensure_table
from sales_manager_api.export_storage import CSV_TYPE
from sales_manager_api.repository import DynamoRepository
from sales_manager_api.settings import Settings
from verify_day11_live import HTTP, port, stop, wait_server
from verify_day15_reports import PARAMS, correct_and_cancel, request, seed, write

ROOT = Path(__file__).resolve().parents[1]
CRITERIA = {"start_date": "2025-12-31", "end_date": "2026-01-03"}


def verify(*, prepare_review=False):
    out = ROOT / ".cache/day17-exports"
    out.mkdir(parents=True, exist_ok=True)
    if not prepare_review:
        (out / "result.json").unlink(missing_ok=True)
    suffix = "review" if prepare_review else uuid4().hex[:12]
    table = bucket = "sales-manager-test-day17-" + suffix
    settings = Settings(
        APP_ENV="test",
        STORE_ID="demo",
        DYNAMODB_TABLE=table,
        S3_EXPORT_BUCKET=bucket,
        AWS_REGION="ap-northeast-1",
        AWS_ENDPOINT_URL="http://127.0.0.1:4566",
    )
    db, s3 = dynamodb_client(settings), s3_client(settings)
    api, created, bucket_created = None, False, False
    base = f"http://127.0.0.1:{port()}"
    checks = []
    result = None
    try:
        created = ensure_table(db, settings)
        buckets = {b["Name"] for b in s3.list_buckets()["Buckets"]}
        if bucket not in buckets:
            s3.create_bucket(
                Bucket=bucket,
                CreateBucketConfiguration={"LocationConstraint": settings.aws_region},
            )
            bucket_created = True
        elif not prepare_review:
            raise RuntimeError("Unexpected existing verification bucket")
        if not created:
            if not prepare_review:
                raise RuntimeError("Unexpected existing verification table")
            return {
                "table": table,
                "bucket": bucket,
                "prepared": False,
                "message": "既存の確認データを保持しました。再投入しません。",
            }
        env = {
            **os.environ,
            "APP_ENV": "test",
            "STORE_ID": "demo",
            "DYNAMODB_TABLE": table,
            "S3_EXPORT_BUCKET": bucket,
            "AWS_REGION": "ap-northeast-1",
            "AWS_ENDPOINT_URL": "http://127.0.0.1:4566",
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
                    base.rsplit(":", 1)[1],
                ],
                cwd=ROOT,
                env=env,
                stdout=log,
                stderr=subprocess.STDOUT,
            )
            wait_server(api, base + "/health")
            coffee, tea, s1, s2, s3_sale, _zero = seed(base)
            correct_and_cancel(base, s1, s2)
            if prepare_review:
                result = {
                    "table": table,
                    "bucket": bucket,
                    "prepared": True,
                    "coffee_id": coffee["id"],
                    "tea_id": tea["id"],
                    "amount_yen": 1430,
                    "sale_count": 3,
                    "quantity": 4,
                    "row_count": 4,
                }
            else:
                spec = yaml.safe_load(
                    (ROOT / "docs/contracts/openapi.yaml").read_text()
                )
                validate = Draft202012Validator(
                    {
                        "components": spec["components"],
                        "$ref": "#/components/schemas/ExportJob",
                    },
                    format_checker=FormatChecker(),
                ).validate

                def create(criteria=CRITERIA, key=None):
                    # Replays explicitly supply the original request key.
                    from urllib.request import Request

                    req = Request(
                        base + "/exports/sales",
                        method="POST",
                        headers={
                            "Content-Type": "application/json",
                            "Idempotency-Key": key or str(uuid4()),
                        },
                        data=json.dumps(criteria).encode(),
                    )
                    try:
                        response = HTTP.open(req, timeout=30)
                    except HTTPError as error:
                        response = error
                    with response:
                        body = json.load(response)
                        if response.status == 201:
                            validate(body)
                        return response.status, response.headers, body

                def download(job):
                    with HTTP.open(base + job["download_url"], timeout=15) as response:
                        body = response.read()
                        assert (
                            response.status == 200
                            and response.headers["Content-Type"] == CSV_TYPE
                        )
                        assert response.headers["Cache-Control"] == "no-store"
                        assert response.headers["X-Content-Type-Options"] == "nosniff"
                        assert UUID(response.headers["X-Request-ID"])
                        assert (
                            response.headers["Content-Disposition"]
                            == f'attachment; filename="{job["filename"]}"'
                        )
                    assert (
                        len(body) == job["byte_size"]
                        and hashlib.sha256(body).hexdigest() == job["sha256"]
                    )
                    assert body.startswith(b"\xef\xbb\xbf") and b"\r\n" in body
                    return body, list(
                        csv.DictReader(
                            io.StringIO(body.decode("utf-8-sig"), newline="")
                        )
                    )

                key = str(uuid4())
                status, headers, job = create(key=key)
                assert status == 201 and headers["Idempotency-Replayed"] == "false"
                original, rows = download(job)
                assert (
                    job["amount_yen"],
                    job["sale_count"],
                    job["quantity"],
                    job["row_count"],
                ) == (1430, 3, 4, 4)
                assert (
                    len(rows) == 4
                    and sum(int(x["line_amount_yen"]) for x in rows) == 1430
                )
                report = request(base, "/reports/sales?" + PARAMS + "&group_by=day")[2]
                assert all(
                    job[k] == report[k]
                    for k in ["amount_yen", "sale_count", "quantity"]
                )
                checks.append(
                    "csv_bom_crlf_four_rows_1430_three_sales_four_items_matches_report"
                )
                assert request(base, "/exports/" + job["job_id"])[2] == job
                status, headers, replay = create(key=key)
                assert (
                    status == 201
                    and replay == job
                    and headers["Idempotency-Replayed"] == "true"
                )
                assert len(s3.list_objects_v2(Bucket=bucket).get("Contents", [])) == 1
                assert create({**CRITERIA, "end_date": "2026-01-02"}, key=key)[0] == 409
                checks.append(
                    "receipt_yaml_first_response_replay_no_second_object_and_conflict"
                )
                updated = write(
                    base,
                    "/sales/" + s3_sale["id"],
                    {
                        "sale_date": s3_sale["sale_date"],
                        "lines": [
                            {
                                "line_id": line["line_id"],
                                "product_id": line["product_id"],
                                "unit_price_yen": line["unit_price_yen"],
                                "quantity": 2,
                            }
                            for line in s3_sale["lines"]
                        ],
                        "reason": "CSV後の訂正",
                    },
                    method="PATCH",
                    version=1,
                )
                assert updated["total_amount_yen"] == 1100
                assert download(job)[0] == original and create(key=key)[2] == job
                newer = create()[2]
                assert newer["amount_yen"] == 1980
                checks.append(
                    "saved_csv_is_immutable_after_correction_new_key_reads_latest"
                )
                filtered = create({**CRITERIA, "product_id": tea["id"]})[2]
                assert filtered["row_count"] == 1 and filtered["amount_yen"] == 330
                assert [r["product_id"] for r in download(filtered)[1]] == [tea["id"]]
                empty = create({"start_date": "2025-09-01", "end_date": "2025-09-02"})[
                    2
                ]
                assert (
                    empty["row_count"]
                    == empty["sale_count"]
                    == empty["amount_yen"]
                    == 0
                    and download(empty)[1] == []
                )
                checks.append("product_filtered_lines_and_empty_header_only")
                risky = '=SUM(1,2)"紅茶\n🍵'
                product = write(
                    base,
                    "/products",
                    {"code": "CSV-RISK", "name": risky, "default_unit_price_yen": 330},
                )
                write(
                    base,
                    "/sales",
                    {
                        "sale_date": "2025-11-01",
                        "lines": [
                            {
                                "product_id": product["id"],
                                "unit_price_yen": 330,
                                "quantity": 1,
                            }
                        ],
                    },
                )
                escaped = create(
                    {"start_date": "2025-11-01", "end_date": "2025-11-01"}
                )[2]
                assert download(escaped)[1][0]["product_name"] == "'" + risky
                checks.append(
                    "real_product_snapshot_unicode_quotes_comma_newline_formula_prefix"
                )

                def one(_):
                    return write(
                        base,
                        "/sales",
                        {
                            "sale_date": "2025-10-01",
                            "lines": [
                                {
                                    "product_id": coffee["id"],
                                    "unit_price_yen": 1,
                                    "quantity": 1,
                                }
                            ],
                        },
                    )

                with ThreadPoolExecutor(max_workers=4) as pool:
                    list(pool.map(one, range(101)))
                paged = create({"start_date": "2025-10-01", "end_date": "2025-10-01"})[
                    2
                ]
                assert (
                    paged["amount_yen"],
                    paged["sale_count"],
                    paged["row_count"],
                ) == (101, 101, 101)
                assert len(download(paged)[1]) == 101
                checks.append("101_sales_query_paging_no_omission_or_duplicate")
                repo = DynamoRepository(db, table, "demo")
                record = repo.get(repo.key("EXPORTS", "JOB#" + job["job_id"]))
                s3.put_object(
                    Bucket=bucket,
                    Key=record["object_key"],
                    Body=original[:-1] + b"x",
                    ContentType=CSV_TYPE,
                )
                try:
                    HTTP.open(base + job["download_url"], timeout=15)
                except HTTPError as error:
                    assert (
                        error.code == 503
                        and json.load(error)["error"]["code"]
                        == "TEMPORARILY_UNAVAILABLE"
                    )
                else:
                    raise AssertionError("Corrupt CSV accepted")
                s3.put_object(
                    Bucket=bucket,
                    Key=record["object_key"],
                    Body=original,
                    ContentType=CSV_TYPE,
                )
                assert download(job)[0] == original
                checks.append(
                    "same_size_corruption_rejected_and_restored_bytes_verified"
                )
                assert (
                    create({"start_date": "2024-01-01", "end_date": "2025-01-01"})[0]
                    == 422
                )
                try:
                    HTTP.open(base + job["download_url"] + "?key=outside", timeout=15)
                except HTTPError as error:
                    assert error.code == 422
                else:
                    raise AssertionError("Storage override accepted")
                checks.append("period_limit_and_download_query_override_rejected")
                stop(api)
                api = subprocess.Popen(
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
                wait_server(api, base + "/health")
                assert download(job)[0] == original
                assert create(key=key)[2] == job
                checks.append("api_restart_retains_csv_metadata_and_first_response")
                result = {
                    "check_count": len(checks),
                    "checks": checks,
                    "real_uvicorn_http": True,
                    "real_ministack_dynamodb_s3": True,
                }
    finally:
        stop(api)
        try:
            if created and not prepare_review:
                db.delete_table(TableName=table)
            if bucket_created and not prepare_review:
                token = None
                while True:
                    page = s3.list_objects_v2(
                        Bucket=bucket, **({"ContinuationToken": token} if token else {})
                    )
                    for item in page.get("Contents", []):
                        s3.delete_object(Bucket=bucket, Key=item["Key"])
                    token = page.get("NextContinuationToken")
                    if not token:
                        break
                s3.delete_bucket(Bucket=bucket)
        finally:
            db.close()
            s3.close()
    result["temporary_api_stopped"] = True
    if prepare_review:
        (ROOT / ".cache/day17-review-fixtures.json").write_text(
            json.dumps(result, ensure_ascii=False, indent=2) + "\n"
        )
    else:
        result.update(temporary_table_deleted=True, temporary_bucket_deleted=True)
        (out / "result.json").write_text(json.dumps(result, indent=2) + "\n")
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prepare-review", action="store_true")
    print(
        json.dumps(
            verify(prepare_review=parser.parse_args().prepare_review),
            ensure_ascii=False,
            indent=2,
        )
    )
