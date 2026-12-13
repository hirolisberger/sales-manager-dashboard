"""Real Cognito -> protected API/business flows, and optional isolated UI tests."""

import argparse
import json
import os
import subprocess
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request
from uuid import uuid4

import jwt
from sales_manager_api.auth_setup import create_pool, seed_products
from sales_manager_api.aws import cognito_client, dynamodb_client, s3_client
from sales_manager_api.bootstrap import ensure_table
from sales_manager_api.settings import Settings
from verify_day11_live import HTTP, port, stop, wait_server

ROOT = Path(__file__).resolve().parents[1]


def call(base, path, body=None, *, token=None, method=None, version=None, key=None):
    headers = {"Accept": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    if body is not None:
        headers["Content-Type"] = "application/json"
        headers["Idempotency-Key"] = key or str(uuid4())
    if version:
        headers["If-Match"] = f'"v{version}"'
    req = Request(
        base + path,
        data=json.dumps(body).encode() if body is not None else None,
        headers=headers,
        method=method or ("POST" if body is not None else "GET"),
    )
    try:
        r = HTTP.open(req, timeout=30)
    except HTTPError as e:
        r = e
    with r:
        raw = r.read()
        return (
            r.status,
            r.headers,
            json.loads(raw)
            if r.headers.get_content_type() == "application/json"
            else raw,
        )


def verify(*, browser=False):
    out = ROOT / (".cache/day19-live" if browser else ".cache/day19-auth")
    out.mkdir(parents=True, exist_ok=True)
    (out / "result.json").unlink(missing_ok=True)
    suffix = uuid4().hex[:12]
    table = "sales-manager-test-day19-" + suffix
    settings = Settings(
        APP_ENV="test",
        DYNAMODB_TABLE=table,
        S3_EXPORT_BUCKET=table,
        STORE_ID="demo",
        AWS_REGION="ap-northeast-1",
        AWS_ENDPOINT_URL="http://127.0.0.1:4566",
    )
    db = dynamodb_client(settings)
    s3 = s3_client(settings)
    cognito = cognito_client(settings)
    created = bucket_created = False
    pool = None
    api = None
    checks = []
    base = f"http://127.0.0.1:{port()}"
    try:
        created = ensure_table(db, settings)
        assert created
        assert table not in {b["Name"] for b in s3.list_buckets()["Buckets"]}
        s3.create_bucket(
            Bucket=table,
            CreateBucketConfiguration={"LocationConstraint": settings.aws_region},
        )
        bucket_created = True
        seed_products(db, settings)
        pool = create_pool(settings, "day19-test-" + suffix)
        env = {
            **os.environ,
            "APP_ENV": "test",
            "DYNAMODB_TABLE": table,
            "S3_EXPORT_BUCKET": table,
            "STORE_ID": "demo",
            "AWS_REGION": settings.aws_region,
            "AWS_ENDPOINT_URL": settings.endpoint_url,
            "COGNITO_POOL_ID": pool["pool_id"],
            "COGNITO_CLIENT_ID": pool["client_id"],
        }
        with (out / "api.log").open("w") as log:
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
            for method, path in [
                ("GET", "/products"),
                ("POST", "/products"),
                ("GET", "/sales"),
                ("POST", "/sales"),
                ("GET", "/reports/sales"),
                ("POST", "/exports/sales"),
                ("GET", "/exports/" + str(uuid4()) + "/download"),
                ("POST", "/imports/sales/preview"),
                ("POST", "/imports/sales"),
            ]:
                status, headers, _ = call(
                    base, path, {} if method == "POST" else None, method=method
                )
                assert status == 401 and headers["WWW-Authenticate"] == "Bearer"
            checks.append("all_business_resources_require_bearer_before_storage")
            assert (
                call(
                    base,
                    "/auth/login",
                    {"username": "demo-admin", "password": "wrong-local-dummy"},
                )[0]
                == 401
            )
            for username in ["demo-viewer", "demo-other-store"]:
                assert (
                    call(
                        base,
                        "/auth/login",
                        {
                            "username": username,
                            "password": pool["credentials"][username],
                        },
                    )[0]
                    == 403
                )
            checks.append("wrong_password_401_non_admin_and_wrong_store_403")

            def login(username="demo-admin"):
                status, headers, value = call(
                    base,
                    "/auth/login",
                    {"username": username, "password": pool["credentials"][username]},
                )
                assert status == 200 and headers["Cache-Control"] == "no-store"
                return value

            first, second = login(), login("demo-admin-2")
            token = first["access_token"]
            other = second["access_token"]
            assert first["actor_id"] != second["actor_id"]
            assert (
                call(base, "/auth/me", token=token)[2]["actor_id"] == first["actor_id"]
            )
            checks.append("real_cognito_access_signature_group_and_two_admin_subjects")
            parts = token.split(".")
            claims = json.loads(jwt.api_jws.base64url_decode(parts[1].encode()))
            claims["sub"] = str(uuid4())
            parts[1] = jwt.api_jws.base64url_encode(
                json.dumps(claims).encode()
            ).decode()
            assert call(base, "/products", token=".".join(parts))[0] == 401
            id_token = cognito.initiate_auth(
                ClientId=pool["client_id"],
                AuthFlow="USER_PASSWORD_AUTH",
                AuthParameters={
                    "USERNAME": "demo-admin",
                    "PASSWORD": pool["credentials"]["demo-admin"],
                },
            )["AuthenticationResult"]["IdToken"]
            assert call(base, "/products", token=id_token)[0] == 401
            alternate = cognito.create_user_pool_client(
                UserPoolId=pool["pool_id"],
                ClientName="other-client",
                GenerateSecret=False,
                ExplicitAuthFlows=["ALLOW_USER_PASSWORD_AUTH"],
            )["UserPoolClient"]["ClientId"]
            alternate_token = cognito.initiate_auth(
                ClientId=alternate,
                AuthFlow="USER_PASSWORD_AUTH",
                AuthParameters={
                    "USERNAME": "demo-admin",
                    "PASSWORD": pool["credentials"]["demo-admin"],
                },
            )["AuthenticationResult"]["AccessToken"]
            assert call(base, "/products", token=alternate_token)[0] == 401
            checks.append("tampered_signature_id_token_and_other_client_rejected")
            products = call(base, "/products?limit=100", token=token)[2]["items"]
            coffee = next(p for p in products if p["code"] == "COFFEE")
            body = {
                "sale_date": "2026-01-01",
                "lines": [
                    {"product_id": coffee["id"], "unit_price_yen": 550, "quantity": 2}
                ],
            }
            key = str(uuid4())
            status, _, sale = call(base, "/sales", body, token=token, key=key)
            assert status == 201
            assert call(base, "/sales", body, token=token, key=key)[2] == sale
            assert call(base, "/sales", body, token=other, key=key)[0] == 201
            history = call(base, "/sales/" + sale["id"] + "/revisions", token=other)[2]
            assert history["items"][0]["actor_id"] == first["actor_id"]
            checks.append(
                "shared_store_sales_authenticated_audit_and_per_actor_idempotency"
            )
            assert (
                call(
                    base,
                    "/sales/" + sale["id"] + "/cancel",
                    {"reason": "認証確認の取消"},
                    token=token,
                    version=1,
                )[0]
                == 200
            )
            raw = (
                (ROOT / "apps/web/public/sales-import-template.csv")
                .read_bytes()
                .decode()
            )
            preview = call(
                base, "/imports/sales/preview", {"csv_text": raw}, token=token
            )[2]
            status, _, imported = call(
                base,
                "/imports/sales",
                {"csv_text": raw, "preview_hash": preview["preview_hash"]},
                token=token,
            )
            assert status == 201 and imported["amount_yen"] == 1980
            preview = call(
                base, "/imports/sales/preview", {"csv_text": raw}, token=other
            )[2]
            assert preview["duplicate_sale_count"] == 2
            sid = imported["items"][0]["sale_id"]
            assert (
                call(base, "/sales/" + sid + "/revisions", token=other)[2]["items"][0][
                    "actor_id"
                ]
                == first["actor_id"]
            )
            checks.append("csv_import_actor_and_external_ids_shared_by_store")
            criteria = {"start_date": "2026-01-01", "end_date": "2026-01-02"}
            report = call(
                base,
                "/reports/sales?start_date=2026-01-01&end_date=2026-01-02&group_by=day",
                token=token,
            )[2]
            status, _, job = call(base, "/exports/sales", criteria, token=token)
            assert status == 201 and job["amount_yen"] == report["amount_yen"]
            assert call(base, job["download_url"], token=token)[0] == 200
            assert call(base, job["download_url"], token=other)[0] == 404
            checks.append("authorized_reports_export_s3_download_and_owner_boundary")
            # Identity cannot be selected by client JSON or custom headers.
            assert (
                call(
                    base,
                    "/sales",
                    {**body, "actor_id": second["actor_id"]},
                    token=token,
                )[0]
                == 422
            )
            assert call(base, "/products?store_id=other", token=token)[0] == 422
            checks.append("client_actor_and_store_override_rejected")
            if browser:
                from verify_day19_web_support import run_browser

                result = run_browser(base, pool, out, env)
                checks += result["checks"]
            result = {
                "check_count": len(checks),
                "checks": checks,
                "real_cognito": True,
                "real_ministack": True,
                "real_aws": False,
                "temporary_api_stopped": True,
                "temporary_pool_table_bucket_deleted": True,
            }
        (out / "result.json").write_text(
            json.dumps(result, ensure_ascii=False, indent=2) + "\n"
        )
        return result
    finally:
        stop(api)
        if pool:
            cognito.delete_user_pool(UserPoolId=pool["pool_id"])
        if bucket_created:
            objects = s3.list_objects_v2(Bucket=table).get("Contents", [])
            for item in objects:
                s3.delete_object(Bucket=table, Key=item["Key"])
            s3.delete_bucket(Bucket=table)
        if created:
            db.delete_table(TableName=table)
            db.get_waiter("table_not_exists").wait(
                TableName=table, WaiterConfig={"Delay": 1, "MaxAttempts": 30}
            )
        db.close()
        s3.close()
        cognito.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--browser", action="store_true")
    print(
        json.dumps(
            verify(browser=parser.parse_args().browser), ensure_ascii=False, indent=2
        )
    )
