"""On-demand reports over store-scoped current day copies, without Scan or GSI."""

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Literal
from uuid import UUID

from pydantic import ValidationError

from sales_manager_api.errors import ApplicationError
from sales_manager_api.report_models import (
    MAX_REPORT_VALUE,
    ProductBucket,
    ProductReport,
    ReportTotals,
    SalesBucket,
    SalesReport,
)
from sales_manager_api.repository import DynamoRepository, StorageError
from sales_manager_api.sale_models import Sale
from sales_manager_api.sale_queries import SaleSearch

QUERY_BUDGET = 1000
SALE_BUDGET = 50_000
PRODUCT_BUDGET = 1000


@dataclass(frozen=True)
class ReportQuery:
    start: date
    end: date
    product_id: str | None
    group_by: Literal["day", "month"] | None

    @classmethod
    def parse(cls, query: Mapping[str, str], *, temporal: bool):
        allowed = {"start_date", "end_date", "product_id"}
        if temporal:
            allowed.add("group_by")
        if set(query) - allowed or (
            temporal and query.get("group_by") not in {"day", "month"}
        ):
            raise ApplicationError(
                422, "VALIDATION_ERROR", "集計条件を確認してください。"
            )
        period = SaleSearch.parse({k: v for k, v in query.items() if k != "group_by"})
        return cls(period.start, period.end, period.product_id, query.get("group_by"))


@dataclass
class Counter:
    amount_yen: int = 0
    sale_count: int = 0
    quantity: int = 0

    def add(self, amount: int, quantity: int, sale_count: int = 1):
        values = (
            self.amount_yen + amount,
            self.quantity + quantity,
            self.sale_count + sale_count,
        )
        if any(type(v) is not int or not 0 <= v <= MAX_REPORT_VALUE for v in values):
            raise ApplicationError(
                422, "REPORT_LIMIT_EXCEEDED", "集計結果が整数の上限を超えました。"
            )
        self.amount_yen, self.quantity, self.sale_count = values

    def public(self):
        return {
            "amount_yen": self.amount_yen,
            "sale_count": self.sale_count,
            "quantity": self.quantity,
        }


def days(start: date, end: date):
    day = start
    while True:
        yield day
        if day == end:
            return
        day += timedelta(days=1)


def budget_error(code="REPORT_BUDGET_EXCEEDED"):
    return ApplicationError(503, code, "集計範囲を小さくして再実行してください。")


class ReportReader:
    def __init__(self, repo: DynamoRepository):
        self.repo = repo

    def _sale(self, item: dict, day: date) -> Sale:
        try:
            sale = Sale.model_validate(
                {k: v for k, v in item.items() if k not in {"PK", "SK"}}
            )
            if (
                str(UUID(sale.id)) != sale.id
                or sale.sale_date != day.isoformat()
                or {k: item.get(k) for k in ("PK", "SK")}
                != self.repo.key("DAY#" + day.isoformat(), "SALE#" + sale.id)
                or sum(line.line_amount_yen for line in sale.lines)
                != sale.total_amount_yen
                or len({line.line_id for line in sale.lines}) != len(sale.lines)
                or any(
                    line.line_no != i + 1
                    or line.line_amount_yen != line.unit_price_yen * line.quantity
                    for i, line in enumerate(sale.lines)
                )
            ):
                raise ValueError
            return sale
        except ValueError, TypeError, ValidationError:
            raise StorageError("保存された売上の整合性を確認してください。") from None

    def report(self, query: ReportQuery, *, temporal: bool):
        total = Counter()
        buckets: dict[str, Counter] = {}
        if temporal:
            for day in days(query.start, query.end):
                bucket = (
                    day.isoformat() if query.group_by == "day" else day.isoformat()[:7]
                )
                buckets.setdefault(bucket, Counter())
        seen: set[str] = set()
        calls = 0
        for day in days(query.start, query.end):
            key = None
            while True:
                if calls >= QUERY_BUDGET:
                    raise budget_error("QUERY_BUDGET_EXCEEDED")
                page = self.repo.query_page(
                    "DAY#" + day.isoformat(),
                    "SALE#",
                    limit=100,
                    last_key=key,
                )
                calls += 1
                for item in page.items:
                    sale = self._sale(item, day)
                    if sale.id in seen:
                        # A move between already-read days cannot be counted twice.
                        raise ApplicationError(
                            503,
                            "REPORT_CHANGED",
                            "売上の変更を検出しました。集計し直してください。",
                        )
                    if len(seen) >= SALE_BUDGET:
                        raise budget_error()
                    seen.add(sale.id)
                    if sale.status != "confirmed":
                        continue
                    lines = [
                        line
                        for line in sale.lines
                        if query.product_id is None
                        or line.product_id == query.product_id
                    ]
                    if not lines:
                        continue
                    amount = sum(line.line_amount_yen for line in lines)
                    quantity = sum(line.quantity for line in lines)
                    total.add(amount, quantity)
                    if temporal:
                        bucket = (
                            sale.sale_date
                            if query.group_by == "day"
                            else sale.sale_date[:7]
                        )
                        buckets[bucket].add(amount, quantity)
                    else:
                        # Several lines of one SKU count as one sale for that SKU.
                        selected: dict[str, Counter] = {}
                        for line in lines:
                            selected.setdefault(line.product_id, Counter()).add(
                                line.line_amount_yen, line.quantity, 0
                            )
                        for product_id, value in selected.items():
                            if product_id not in buckets:
                                if len(buckets) >= PRODUCT_BUDGET:
                                    raise budget_error()
                                buckets[product_id] = Counter()
                            buckets[product_id].add(value.amount_yen, value.quantity)
                key = page.last_key
                if key is None:
                    break
        head = {
            "start_date": query.start.isoformat(),
            "end_date": query.end.isoformat(),
            **ReportTotals(**total.public()).model_dump(),
        }
        if temporal:
            return SalesReport(
                **head,
                group_by=query.group_by,
                rows=[
                    SalesBucket(bucket=k, **v.public())
                    for k, v in sorted(buckets.items())
                ],
            ).model_dump()
        return ProductReport(
            **head,
            rows=[
                ProductBucket(product_id=k, **v.public())
                for k, v in sorted(buckets.items())
            ],
        ).model_dump()
