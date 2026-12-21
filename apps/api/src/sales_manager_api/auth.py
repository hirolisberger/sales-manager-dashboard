"""Cognito access-token authentication: fixed JWKS and store admin group."""

import json
import re
import threading
import time
from collections import deque
from dataclasses import dataclass
from typing import Annotated
from urllib.request import HTTPRedirectHandler, ProxyHandler, build_opener
from uuid import UUID

import jwt
from botocore.exceptions import BotoCoreError, ClientError
from fastapi import Depends, HTTPException, Request

from sales_manager_api.aws import cognito_client
from sales_manager_api.errors import ApplicationError


def unauthenticated():
    return HTTPException(
        401, headers={"WWW-Authenticate": "Bearer", "Cache-Control": "no-store"}
    )


@dataclass(frozen=True)
class Principal:
    actor_id: str
    store_id: str
    expires_at: int


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


class CognitoAuth:
    def __init__(self, settings, *, fetch_keys=None, deployed=False):
        self.deployed = deployed
        self.settings = settings
        self.fetch_keys = fetch_keys or self._keys
        self._cache = {}
        self._until = 0
        self._last_refresh = -10
        self._lock = threading.Lock()
        self._attempts = deque()

    @property
    def runtime_ready(self) -> bool:
        # Only the Lambda entry point supplies the deployment signing key.
        return self.settings.app_env in {"local", "test"} or (
            self.settings.app_env == "aws" and self.deployed
        )

    def configured(self):
        s = self.settings
        if not self.runtime_ready:
            raise ApplicationError(503, "AUTH_UNAVAILABLE", "認証を利用できません。")
        if not re.fullmatch(
            re.escape(s.aws_region) + r"_[A-Za-z0-9]{1,64}", s.cognito_pool_id
        ) or not re.fullmatch(r"[A-Za-z0-9]{1,128}", s.cognito_client_id):
            raise ApplicationError(
                503, "AUTH_UNAVAILABLE", "認証設定を確認してください。"
            )

    @property
    def issuer(self):
        return f"https://cognito-idp.{self.settings.aws_region}.amazonaws.com/{self.settings.cognito_pool_id}"

    def _keys(self):
        # The token's iss/jku never selects a network destination. No proxies/redirects.
        self.configured()
        base = (
            self.issuer
            if self.settings.app_env == "aws"
            else f"{self.settings.endpoint_url}/{self.settings.cognito_pool_id}"
        )
        url = f"{base}/.well-known/jwks.json"
        with build_opener(ProxyHandler({}), NoRedirect()).open(
            url, timeout=3
        ) as response:
            if response.headers.get_content_type() != "application/json":
                raise ValueError
            data = response.read(65537)
            if len(data) > 65536:
                raise ValueError
            return json.loads(data)

    def _key(self, kid):
        with self._lock:
            now = time.monotonic()
            if now >= self._until or kid not in self._cache:
                if now - self._last_refresh < 1:
                    if kid in self._cache and now < self._until:
                        return self._cache[kid]
                    if now >= self._until:
                        raise ApplicationError(
                            503, "AUTH_UNAVAILABLE", "認証を利用できません。"
                        )
                    raise unauthenticated()
                self._last_refresh = now
                try:
                    document = self.fetch_keys()
                    keys = document["keys"]
                    if not isinstance(keys, list) or not 1 <= len(keys) <= 10:
                        raise ValueError
                    fresh = {}
                    for value in keys:
                        key_id = value["kid"]
                        if (
                            not isinstance(key_id, str)
                            or not 1 <= len(key_id) <= 256
                            or key_id in fresh
                            or value.get("kty") != "RSA"
                            or value.get("alg", "RS256") != "RS256"
                            or value.get("use", "sig") != "sig"
                        ):
                            raise ValueError
                        public_key = jwt.PyJWK.from_dict(value, algorithm="RS256").key
                        if public_key.key_size < 2048:
                            raise ValueError
                        fresh[key_id] = public_key
                    self._cache, self._until = fresh, now + 60
                except Exception:
                    raise ApplicationError(
                        503, "AUTH_UNAVAILABLE", "認証を利用できません。"
                    ) from None
            if kid not in self._cache:
                raise unauthenticated()
            return self._cache[kid]

    def token(self, token):
        self.configured()
        try:
            if not isinstance(token, str) or not 1 <= len(token) <= 16384:
                raise ValueError
            header = jwt.get_unverified_header(token)
            if (
                set(header) - {"alg", "kid", "typ"}
                or header.get("alg") != "RS256"
                or not isinstance(header.get("kid"), str)
                or not 1 <= len(header["kid"]) <= 256
                or header.get("typ", "JWT") != "JWT"
            ):
                raise ValueError
            claims = jwt.decode(
                token,
                self._key(header["kid"]),
                algorithms=["RS256"],
                issuer=self.issuer,
                options={
                    "verify_aud": False,
                    "require": ["exp", "iat", "sub", "iss", "token_use", "client_id"],
                },
            )
            if (
                claims["token_use"] != "access"
                or claims["client_id"] != self.settings.cognito_client_id
                or str(UUID(claims["sub"])) != claims["sub"]
            ):
                raise ValueError
            if (
                type(claims["iat"]) is not int
                or type(claims["exp"]) is not int
                or not 0 < claims["exp"] - claims["iat"] <= 3600
            ):
                raise ValueError
        except jwt.PyJWTError, ValueError, TypeError, KeyError:
            raise unauthenticated() from None
        groups = claims.get("cognito:groups", [])
        if (
            not isinstance(groups, list)
            or any(not isinstance(g, str) for g in groups)
            or f"sales-{self.settings.store_id}-admins" not in groups
        ):
            raise HTTPException(403, headers={"Cache-Control": "no-store"})
        return Principal(claims["sub"], self.settings.store_id, claims["exp"])

    def principal(self, headers):
        values = headers.getlist("authorization")
        if len(values) != 1 or not re.fullmatch(
            r"Bearer [A-Za-z0-9_.-]{1,16384}", values[0]
        ):
            raise unauthenticated()
        return self.token(values[0][7:])

    def login(self, username, password):
        self.configured()
        with self._lock:
            now = time.monotonic()
            while self._attempts and self._attempts[0] <= now - 60:
                self._attempts.popleft()
            if len(self._attempts) >= 30:
                raise HTTPException(
                    429, headers={"Retry-After": "60", "Cache-Control": "no-store"}
                )
            self._attempts.append(now)
        client = cognito_client(self.settings)
        try:
            value = client.initiate_auth(
                ClientId=self.settings.cognito_client_id,
                AuthFlow="USER_PASSWORD_AUTH",
                AuthParameters={"USERNAME": username, "PASSWORD": password},
            )
        except ClientError as error:
            if error.response.get("Error", {}).get("Code") in {
                "NotAuthorizedException",
                "UserNotFoundException",
                "UserNotConfirmedException",
                "PasswordResetRequiredException",
            }:
                raise unauthenticated() from None
            raise ApplicationError(
                503, "AUTH_UNAVAILABLE", "認証を利用できません。"
            ) from None
        except BotoCoreError:
            raise ApplicationError(
                503, "AUTH_UNAVAILABLE", "認証を利用できません。"
            ) from None
        finally:
            client.close()
        if "ChallengeName" in value:
            raise ApplicationError(
                409,
                "AUTH_CHALLENGE_REQUIRED",
                "管理者にアカウント設定を確認してください。",
            )
        token = value.get("AuthenticationResult", {}).get("AccessToken")
        principal = self.token(token)
        return {
            "access_token": token,
            "token_type": "Bearer",
            "expires_at": principal.expires_at,
            "actor_id": principal.actor_id,
            "store_id": principal.store_id,
        }


def require_admin(request: Request):
    auth = request.app.state.auth
    if not auth.runtime_ready:
        raise ApplicationError(
            503, "TEMPORARILY_UNAVAILABLE", "APIの実行環境を確認してください。"
        )
    return auth.principal(request.headers)


Admin = Annotated[Principal, Depends(require_admin)]
