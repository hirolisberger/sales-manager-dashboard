"""Local/test-only read reports with the same SDK boundary as sale operations."""

from typing import Annotated

from fastapi import APIRouter, Depends, Request
from starlette.responses import JSONResponse

from sales_manager_api.errors import ApplicationError
from sales_manager_api.reports import ReportQuery, ReportReader
from sales_manager_api.sale_routes import Service

router = APIRouter(prefix="/reports")


def report_reader(service: Service):
    return ReportReader(service.repo)


Reader = Annotated[ReportReader, Depends(report_reader)]


def response(request: Request, reader: ReportReader, *, temporal: bool):
    query = request.query_params
    if any(len(query.getlist(name)) != 1 for name in query):
        raise ApplicationError(
            422, "VALIDATION_ERROR", "同じ集計条件を複数指定できません。"
        )
    result = reader.report(
        ReportQuery.parse(query, temporal=temporal), temporal=temporal
    )
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


@router.get("/sales", operation_id="salesReport")
def sales_report(request: Request, reader: Reader):
    return response(request, reader, temporal=True)


@router.get("/products", operation_id="productReport")
def product_report(request: Request, reader: Reader):
    return response(request, reader, temporal=False)
