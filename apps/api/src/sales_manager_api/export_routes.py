"""Local/test CSV creation, receipts and server-proxied downloads."""

from typing import Annotated

from fastapi import APIRouter, Depends, Request
from starlette.responses import JSONResponse, Response

from sales_manager_api.aws import s3_client
from sales_manager_api.errors import ApplicationError
from sales_manager_api.export_models import ExportRequest
from sales_manager_api.export_storage import CSV_TYPE, ExportStorage
from sales_manager_api.exports import ExportService
from sales_manager_api.product_routes import single_header, uuid_text
from sales_manager_api.sale_routes import Service

router = APIRouter(prefix="/exports")


def export_service(request: Request, service: Service):
    settings = request.app.state.settings
    client = s3_client(settings)
    try:
        yield ExportService(
            service.repo,
            ExportStorage(client, settings.s3_export_bucket),
            actor=service.actor,
        )
    finally:
        client.close()


Exports = Annotated[ExportService, Depends(export_service)]


def no_query(request: Request):
    if request.query_params:
        raise ApplicationError(
            422, "VALIDATION_ERROR", "URLに出力条件を追加できません。"
        )


@router.post("/sales", operation_id="createSalesExport", status_code=201)
def create_export(request: Request, body: ExportRequest, service: Exports):
    no_query(request)
    key = uuid_text(single_header(request, "Idempotency-Key"), header=True)
    result = service.create(body, key)
    return JSONResponse(
        result.body,
        status_code=201,
        headers={
            "Cache-Control": "no-store",
            "Idempotency-Replayed": str(result.replayed).lower(),
        },
    )


@router.get("/{job_id}", operation_id="getExport")
def get_export(job_id: str, request: Request, service: Exports):
    no_query(request)
    return JSONResponse(
        service.get(uuid_text(job_id)), headers={"Cache-Control": "no-store"}
    )


@router.get("/{job_id}/download", operation_id="downloadSalesExport")
def download_export(job_id: str, request: Request, service: Exports):
    no_query(request)
    receipt, body = service.download(uuid_text(job_id))
    return Response(
        body,
        headers={
            "Content-Type": CSV_TYPE,
            "Content-Disposition": f'attachment; filename="{receipt["filename"]}"',
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "X-Export-SHA256": receipt["sha256"],
        },
    )
