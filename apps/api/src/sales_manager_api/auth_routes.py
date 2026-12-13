"""Local authentication endpoints. Credentials/tokens never enter application logs."""

import json

from fastapi import APIRouter, Request
from pydantic import Field, ValidationError
from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse

from sales_manager_api.auth import Admin
from sales_manager_api.errors import ApplicationError
from sales_manager_api.import_routes import unique
from sales_manager_api.schemas import ApiModel

router = APIRouter(prefix="/auth")


class LoginInput(ApiModel):
    username: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_.@+-]+$")
    password: str = Field(min_length=1, max_length=256)


@router.post("/login", operation_id="login")
async def login(request: Request):
    if (
        request.query_params
        or request.headers.get("content-type", "").split(";")[0].strip().lower()
        != "application/json"
    ):
        raise ApplicationError(415, "INVALID_REQUEST", "JSONで送信してください。")
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > 4096:
            raise ApplicationError(
                413, "INVALID_REQUEST", "入力サイズを確認してください。"
            )
        raw.extend(chunk)
    try:
        body = LoginInput.model_validate(
            json.loads(raw.decode(), object_pairs_hook=unique)
        )
    except ValueError, ValidationError:
        raise ApplicationError(
            400, "INVALID_REQUEST", "ログイン情報の形式を確認してください。"
        ) from None
    value = await run_in_threadpool(
        request.app.state.auth.login, body.username, body.password
    )
    return JSONResponse(
        value, headers={"Cache-Control": "no-store", "Pragma": "no-cache"}
    )


@router.get("/me", operation_id="currentUser")
def me(principal: Admin):
    return JSONResponse(
        {
            "actor_id": principal.actor_id,
            "store_id": principal.store_id,
            "expires_at": principal.expires_at,
        },
        headers={"Cache-Control": "no-store"},
    )
