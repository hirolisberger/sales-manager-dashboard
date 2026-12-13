"""Exercise the real authentication gate; no legacy identity mocks apply here."""

import json
import logging
import time
from unittest.mock import Mock, patch
from uuid import uuid4

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from sales_manager_api.app import create_app
from sales_manager_api.auth import CognitoAuth
from sales_manager_api.errors import ApplicationError
from sales_manager_api.settings import Settings
from test_imports import ImportRepo, product


@pytest.fixture
def auth():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(key.public_key()))
    jwk.update(kid="known", use="sig", alg="RS256")
    settings = Settings(
        APP_ENV="test",
        COGNITO_POOL_ID="ap-northeast-1_UnitPool",
        COGNITO_CLIENT_ID="unitclient",
    )
    fetch = Mock(return_value={"keys": [jwk]})
    service = CognitoAuth(settings, fetch_keys=fetch)

    def token(changes=None, header=None, signing=None):
        now = int(time.time())
        claims = {
            "sub": str(uuid4()),
            "iss": service.issuer,
            "client_id": "unitclient",
            "token_use": "access",
            "iat": now,
            "exp": now + 900,
            "cognito:groups": ["sales-demo-admins"],
        }
        claims.update(changes or {})
        return jwt.encode(
            claims,
            signing or key,
            algorithm="RS256",
            headers={"kid": "known", **(header or {})},
        )

    app = create_app(settings)
    app.state.auth = service
    with TestClient(app) as client:
        yield service, client, token, fetch, key, jwk


def test_valid_access_and_cache(auth):
    service, client, token, fetch, _, _ = auth
    value = token()
    response = client.get("/auth/me", headers={"Authorization": "Bearer " + value})
    assert response.status_code == 200 and response.json()["store_id"] == "demo"
    assert response.headers["cache-control"] == "no-store"
    assert "access_token" not in response.text
    assert (
        client.get("/auth/me", headers={"Authorization": "Bearer " + value}).status_code
        == 200
    )
    assert fetch.call_count == 1


@pytest.mark.parametrize(
    "headers",
    [
        {},
        {"Authorization": "Basic opaque"},
        {"Authorization": "Bearer "},
        {"Authorization": "bearer abc"},
        {"Authorization": "Bearer a b"},
        {"Authorization": "Bearer " + "x" * 16385},
    ],
)
def test_missing_or_bad_authorization_no_keys(auth, headers):
    _, client, _, fetch, _, _ = auth
    with patch(
        "sales_manager_api.product_routes.dynamodb_client",
        side_effect=AssertionError("No SDK"),
    ):
        r = client.get("/products", headers=headers)
    assert r.status_code == 401 and r.headers["www-authenticate"] == "Bearer"
    fetch.assert_not_called()


def test_duplicate_authorization_headers(auth):
    _, client, token, fetch, _, _ = auth
    value = "Bearer " + token()
    assert (
        client.get(
            "/auth/me", headers=[("Authorization", value), ("Authorization", value)]
        ).status_code
        == 401
    )
    fetch.assert_not_called()


@pytest.mark.parametrize(
    "changes",
    [
        {"iss": "https://evil.example/pool"},
        {"client_id": "anotherclient"},
        {"token_use": "id"},
        {"sub": "not-a-uuid"},
        {"sub": 1},
        {"exp": 0},
        {"exp": None},
        {"exp": True},
        {"iat": True},
        {"iat": int(time.time()) + 120},
        {"nbf": int(time.time()) + 120},
        {"exp": int(time.time()) + 7200},
        {"iat": None},
    ],
)
def test_bad_claims_are_401(auth, changes):
    _, client, token, _, _, _ = auth
    r = client.get("/auth/me", headers={"Authorization": "Bearer " + token(changes)})
    assert r.status_code == 401 and "evil.example" not in r.text


@pytest.mark.parametrize(
    "missing", ["sub", "iss", "client_id", "token_use", "iat", "exp"]
)
def test_missing_required_claim(auth, missing):
    service, client, token, _, key, _ = auth
    original = jwt.decode(token(), options={"verify_signature": False})
    original.pop(missing)
    value = jwt.encode(original, key, algorithm="RS256", headers={"kid": "known"})
    assert (
        client.get("/auth/me", headers={"Authorization": "Bearer " + value}).status_code
        == 401
    )


@pytest.mark.parametrize(
    "changes",
    [
        {"cognito:groups": []},
        {"cognito:groups": ["sales-other-admins"]},
        {"cognito:groups": "sales-demo-admins"},
        {"cognito:groups": [1]},
    ],
)
def test_valid_user_without_this_store_admin_group_is_403(auth, changes):
    _, client, token, _, _, _ = auth
    with patch(
        "sales_manager_api.product_routes.dynamodb_client",
        side_effect=AssertionError("No storage"),
    ):
        r = client.get(
            "/products", headers={"Authorization": "Bearer " + token(changes)}
        )
    assert r.status_code == 403


@pytest.mark.parametrize(
    "header",
    [
        {"kid": "unknown"},
        {"jku": "http://evil.example"},
        {"crit": ["alg"]},
        {"jwk": {}},
        {"typ": "other"},
    ],
)
def test_untrusted_headers_never_select_network_destination(auth, header):
    _, client, token, _, _, _ = auth
    r = client.get(
        "/auth/me", headers={"Authorization": "Bearer " + token(header=header)}
    )
    assert r.status_code == 401 and "evil.example" not in r.text


def test_tampering_and_wrong_algorithm(auth):
    _, client, token, _, _, _ = auth
    value = token().split(".")
    claims = json.loads(jwt.api_jws.base64url_decode(value[1].encode()))
    claims["sub"] = str(uuid4())
    value[1] = jwt.api_jws.base64url_encode(json.dumps(claims).encode()).decode()
    assert (
        client.get(
            "/auth/me", headers={"Authorization": "Bearer " + ".".join(value)}
        ).status_code
        == 401
    )
    forged = jwt.encode(
        {"sub": str(uuid4())}, "a" * 32, algorithm="HS256", headers={"kid": "known"}
    )
    assert (
        client.get(
            "/auth/me", headers={"Authorization": "Bearer " + forged}
        ).status_code
        == 401
    )


@pytest.mark.parametrize(
    "document",
    [{}, {"keys": []}, {"keys": [{"kid": "known", "kty": "oct"}]}, {"keys": [{}, {}]}],
)
def test_bad_jwks_is_safe_503(auth, document):
    _, client, token, fetch, _, _ = auth
    fetch.return_value = document
    r = client.get("/auth/me", headers={"Authorization": "Bearer " + token()})
    assert r.status_code == 503 and r.json()["error"]["code"] == "AUTH_UNAVAILABLE"


def test_key_rotation_refresh_and_outage(auth):
    service, _, token, fetch, _, jwk = auth
    service.token(token())
    service._until = 0
    service._last_refresh = -10
    new = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    replacement = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(new.public_key()))
    replacement.update(kid="new", alg="RS256", use="sig")
    fetch.return_value = {"keys": [replacement]}
    assert service.token(token(header={"kid": "new"}, signing=new))
    assert fetch.call_count == 2
    service._until = 0
    service._last_refresh = -10
    fetch.side_effect = OSError("PRIVATE")
    with pytest.raises(ApplicationError) as r:
        service.token(token(header={"kid": "new"}, signing=new))
    assert r.value.status_code == 503


@pytest.mark.parametrize(
    "method,path",
    [
        ("GET", "/products"),
        ("POST", "/products"),
        ("GET", "/sales"),
        ("POST", "/sales"),
        ("PATCH", "/sales/" + "0" * 36),
        ("GET", "/reports/sales"),
        ("POST", "/exports/sales"),
        ("GET", "/exports/" + "0" * 36 + "/download"),
        ("POST", "/imports/sales/preview"),
        ("POST", "/imports/sales"),
    ],
)
def test_all_business_route_families_protected(auth, method, path):
    _, client, _, _, _, _ = auth
    with (
        patch(
            "sales_manager_api.product_routes.dynamodb_client",
            side_effect=AssertionError("No storage"),
        ),
        patch(
            "sales_manager_api.sale_routes.dynamodb_client",
            side_effect=AssertionError("No storage"),
        ),
    ):
        r = client.request(method, path, json={})
    assert r.status_code == 401


def test_health_works_without_auth_configuration_or_network():
    with patch("socket.socket.connect", side_effect=AssertionError("No network")):
        with TestClient(create_app(Settings())) as client:
            assert client.get("/health").status_code == 200
            assert client.get("/products").status_code == 401
    with TestClient(create_app(Settings(APP_ENV="test"))) as client:
        assert (
            client.get(
                "/products", headers={"Authorization": "Bearer a.b.c"}
            ).status_code
            == 503
        )


def test_aws_mode_auth_disabled_before_cognito_sdk():
    with TestClient(
        create_app(Settings(APP_ENV="aws", AWS_REGION="ap-northeast-1"))
    ) as client:
        with patch(
            "sales_manager_api.auth.cognito_client",
            side_effect=AssertionError("No AWS"),
        ):
            assert (
                client.post(
                    "/auth/login", json={"username": "demo-admin", "password": "dummy"}
                ).status_code
                == 503
            )


def test_login_success_wrong_credentials_challenge_rate_limit_and_safe_logs(
    auth, caplog
):
    service, client, token, _, _, _ = auth
    sdk = Mock()
    sdk.initiate_auth.return_value = {"AuthenticationResult": {"AccessToken": token()}}
    caplog.set_level(logging.INFO)
    with patch("sales_manager_api.auth.cognito_client", return_value=sdk):
        r = client.post(
            "/auth/login",
            json={"username": "demo-admin", "password": "PRIVATE_PASSWORD"},
        )
    assert (
        r.status_code == 200
        and r.json()["token_type"] == "Bearer"
        and r.headers["cache-control"] == "no-store"
    )
    assert (
        "PRIVATE_PASSWORD" not in caplog.text
        and r.json()["access_token"] not in caplog.text
    )
    sdk.close.assert_called_once()
    sdk.initiate_auth.return_value = {"ChallengeName": "NEW_PASSWORD_REQUIRED"}
    with patch("sales_manager_api.auth.cognito_client", return_value=sdk):
        assert (
            client.post(
                "/auth/login", json={"username": "demo-admin", "password": "dummy"}
            ).status_code
            == 409
        )
        service._attempts.extend([time.monotonic()] * 30)
        assert (
            client.post(
                "/auth/login", json={"username": "demo-admin", "password": "dummy"}
            ).status_code
            == 429
        )


def test_login_errors_and_transport_limits(auth):
    from botocore.exceptions import ClientError

    _, client, _, _, _, _ = auth
    sdk = Mock()
    sdk.initiate_auth.side_effect = ClientError(
        {"Error": {"Code": "NotAuthorizedException", "Message": "PRIVATE"}},
        "InitiateAuth",
    )
    with patch("sales_manager_api.auth.cognito_client", return_value=sdk):
        r = client.post(
            "/auth/login", json={"username": "demo-admin", "password": "dummy"}
        )
    assert r.status_code == 401 and "PRIVATE" not in r.text
    assert (
        client.post(
            "/auth/login",
            content="x" * 4097,
            headers={"Content-Type": "application/json"},
        ).status_code
        == 413
    )
    assert (
        client.post(
            "/auth/login", content="{}", headers={"Content-Type": "text/plain"}
        ).status_code
        == 415
    )
    assert (
        client.post(
            "/auth/login",
            content='{"username":"a","username":"b","password":"x"}',
            headers={"Content-Type": "application/json"},
        ).status_code
        == 400
    )


def test_signed_actor_propagates_to_sales_and_imports(auth):
    from fastapi import Request
    from sales_manager_api.auth import Admin
    from sales_manager_api.sale_routes import sale_service
    from sales_manager_api.sales import SaleService

    service, client, token, _, _, _ = auth
    repo = ImportRepo()
    p = product(repo)

    def local(request: Request, principal: Admin):
        return SaleService(repo, actor=principal.actor_id)

    client.app.dependency_overrides[sale_service] = local
    value = token()
    sub = jwt.decode(value, options={"verify_signature": False})["sub"]
    headers = {"Authorization": "Bearer " + value, "Idempotency-Key": str(uuid4())}
    r = client.post(
        "/sales",
        headers=headers,
        json={
            "sale_date": "2026-01-01",
            "lines": [{"product_id": p["id"], "unit_price_yen": 550, "quantity": 1}],
        },
    )
    assert r.status_code == 201
    revision = repo.get(repo.key("SALE#" + r.json()["id"], "REV#0000000001"))
    assert revision["actor_id"] == sub
    raw = (
        "external_sale_id,sale_date,product_code,unit_price_yen,quantity\n"
        "AUTH-1,2026-01-01,COFFEE,550,1\n"
    )
    preview = client.post(
        "/imports/sales/preview", headers=headers, json={"csv_text": raw}
    ).json()
    headers["Idempotency-Key"] = str(uuid4())
    r = client.post(
        "/imports/sales",
        headers=headers,
        json={"csv_text": raw, "preview_hash": preview["preview_hash"]},
    )
    assert r.status_code == 201
    revision = repo.get(
        repo.key("SALE#" + r.json()["items"][0]["sale_id"], "REV#0000000001")
    )
    assert revision["actor_id"] == sub


def test_weak_provider_key_rejected_and_outage_does_not_become_invalid_login(auth):
    service, client, token, fetch, _, _ = auth
    key = rsa.generate_private_key(public_exponent=65537, key_size=1024)
    jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(key.public_key()))
    jwk.update(kid="known", alg="RS256", use="sig")
    fetch.return_value = {"keys": [jwk]}
    for _ in range(2):
        response = client.get(
            "/auth/me", headers={"Authorization": "Bearer " + token()}
        )
        assert response.status_code == 503


def test_auth_setup_output_outside_cache_rejected_before_sdk(tmp_path):
    from sales_manager_api.auth_setup import prepare_review

    with patch(
        "sales_manager_api.auth_setup.dynamodb_client",
        side_effect=AssertionError("No SDK"),
    ):
        with pytest.raises(ValueError):
            prepare_review(tmp_path)
