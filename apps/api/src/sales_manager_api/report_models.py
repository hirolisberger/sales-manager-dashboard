"""Bounded integer report responses matching the canonical OpenAPI YAML."""

from typing import Annotated, Literal

from pydantic import Field

from sales_manager_api.schemas import ApiModel

MAX_REPORT_VALUE = 9_007_199_254_740_991
ReportValue = Annotated[int, Field(ge=0, le=MAX_REPORT_VALUE)]


class ReportTotals(ApiModel):
    amount_yen: ReportValue = 0
    sale_count: ReportValue = 0
    quantity: ReportValue = 0


class SalesBucket(ReportTotals):
    bucket: str = Field(pattern=r"^[0-9]{4}-[0-9]{2}(-[0-9]{2})?$")


class ProductBucket(ReportTotals):
    product_id: str = Field(json_schema_extra={"format": "uuid"})


class SalesReport(ReportTotals):
    start_date: str = Field(json_schema_extra={"format": "date"})
    end_date: str = Field(json_schema_extra={"format": "date"})
    group_by: Literal["day", "month"]
    rows: list[SalesBucket] = Field(max_length=366)


class ProductReport(ReportTotals):
    start_date: str = Field(json_schema_extra={"format": "date"})
    end_date: str = Field(json_schema_extra={"format": "date"})
    rows: list[ProductBucket] = Field(max_length=1000)
