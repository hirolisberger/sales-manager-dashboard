"""Read-only CSV validation and explicit local/test all-or-nothing import."""

import json
from typing import Annotated

from fastapi import APIRouter, Depends, Request
from pydantic import ValidationError
from starlette.responses import JSONResponse

from sales_manager_api.errors import ApplicationError
from sales_manager_api.import_models import ImportCommit, ImportInput
from sales_manager_api.imports import ImportService
from sales_manager_api.product_routes import single_header, uuid_text
from sales_manager_api.sale_routes import Service

router = APIRouter(prefix="/imports/sales")


def importer(service: Service):
    return ImportService(service.repo, actor=service.actor, clock=service.clock)


Importer = Annotated[ImportService, Depends(importer)]


def unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError
        result[key] = value
    return result


async def body(request, model):
    if request.query_params:
        raise ApplicationError(
            422, "VALIDATION_ERROR", "URLに取込条件を指定できません。"
        )
    if (
        request.headers.get("content-type", "").split(";")[0].strip().lower()
        != "application/json"
    ):
        raise ApplicationError(415, "INVALID_REQUEST", "JSONで送信してください。")
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > 400 * 1024:
            raise ApplicationError(
                413, "IMPORT_TOO_LARGE", "取込データのサイズを確認してください。"
            )
        raw.extend(chunk)
    try:
        value = json.loads(raw.decode("utf-8"), object_pairs_hook=unique)
    except UnicodeError, ValueError:
        raise ApplicationError(
            400, "INVALID_JSON", "JSONの形式を確認してください。"
        ) from None
    try:
        return model.model_validate(value)
    except ValidationError:
        raise ApplicationError(
            422, "VALIDATION_ERROR", "CSV本文と検証結果の指定を確認してください。"
        ) from None


@router.post("/preview", operation_id="previewSalesImport")
async def preview(request: Request, service: Importer):
    value = await body(request, ImportInput)
    # Blocking SDK work runs in the worker pool, as do the existing sync routes.
    from starlette.concurrency import run_in_threadpool

    result = await run_in_threadpool(service.preview, value.csv_text)
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


@router.post("", operation_id="commitSalesImport", status_code=201)
async def commit(request: Request, service: Importer):
    value = await body(request, ImportCommit)
    key = uuid_text(single_header(request, "Idempotency-Key"), header=True)
    from starlette.concurrency import run_in_threadpool

    result, replayed = await run_in_threadpool(service.commit, value, key)
    return JSONResponse(
        result,
        status_code=201,
        headers={
            "Cache-Control": "no-store",
            "Idempotency-Replayed": str(replayed).lower(),
        },
    )
