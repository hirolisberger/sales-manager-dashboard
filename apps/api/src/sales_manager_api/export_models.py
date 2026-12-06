"""Synchronous, immutable CSV export receipts; no background job worker."""

from typing import Literal
from uuid import UUID

from pydantic import Field, field_validator, model_validator

from sales_manager_api.report_models import ReportTotals
from sales_manager_api.reports import ReportQuery
from sales_manager_api.schemas import ApiModel

MAX_CSV_BYTES = 2 * 1024 * 1024
MAX_CSV_ROWS = 10_000


class ExportRequest(ApiModel):
    start_date: str
    end_date: str
    product_id: str | None = None

    @field_validator("product_id", mode="before")
    @classmethod
    def product(cls, value):
        if type(value) is not str:
            raise ValueError("Product UUID required")
        normalized = str(UUID(value))
        if normalized != value.lower():
            raise ValueError("Canonical UUID required")
        return normalized

    @model_validator(mode="after")
    def period(self):
        ReportQuery.parse(self.criteria(), temporal=False)
        return self

    def criteria(self):
        return self.model_dump(exclude_none=True)


class ExportJob(ReportTotals):
    job_id: str = Field(pattern=r"^[0-9a-f-]{36}$")
    status: Literal["completed"] = "completed"
    criteria: ExportRequest
    created_at: str
    completed_at: str
    expires_at: str
    download_url: str = Field(pattern=r"^/exports/[0-9a-f-]{36}/download$")
    filename: str = Field(pattern=r"^sales-[0-9a-f-]{36}\.csv$")
    row_count: int = Field(ge=0, le=MAX_CSV_ROWS)
    byte_size: int = Field(ge=1, le=MAX_CSV_BYTES)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
