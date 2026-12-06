"""Bounded CSV from the exact same current-sale selector as reports."""

import csv
import io
import unicodedata
from dataclasses import dataclass

from sales_manager_api.errors import ApplicationError
from sales_manager_api.export_models import MAX_CSV_BYTES, MAX_CSV_ROWS
from sales_manager_api.reports import Counter, ReportQuery, ReportReader

COLUMNS = (
    "sale_id",
    "sale_version",
    "sale_date",
    "line_id",
    "line_no",
    "product_id",
    "product_code",
    "product_name",
    "unit_price_yen",
    "quantity",
    "line_amount_yen",
    "currency",
)


def safe_text(value: str) -> str:
    # CSV quoting separates cells; this prefix treats risky text as text on import.
    stripped = value
    while stripped and (
        stripped[0].isspace() or unicodedata.category(stripped[0]) in {"Cf", "Cc"}
    ):
        stripped = stripped[1:]
    leading_control = bool(value) and unicodedata.category(value[0]) in {"Cf", "Cc"}
    if leading_control or unicodedata.normalize("NFKC", stripped).startswith(
        ("=", "+", "-", "@")
    ):
        return "'" + value
    return value


@dataclass(frozen=True)
class CsvData:
    body: bytes
    row_count: int
    totals: dict


def generate_csv(reader: ReportReader, query: ReportQuery) -> CsvData:
    output = bytearray(b"\xef\xbb\xbf")
    cell = io.StringIO(newline="")
    writer = csv.writer(cell, quoting=csv.QUOTE_ALL, lineterminator="\r\n")

    def append(values):
        cell.seek(0)
        cell.truncate(0)
        writer.writerow(values)
        data = cell.getvalue().encode("utf-8")
        if len(output) + len(data) > MAX_CSV_BYTES:
            raise ApplicationError(
                422,
                "EXPORT_LIMIT_EXCEEDED",
                "CSVが上限を超えました。期間や商品を絞ってください。",
            )
        output.extend(data)

    append(COLUMNS)
    count, total = 0, Counter()
    for sale, lines in reader.selected_sales(query):
        total.add(
            sum(line.line_amount_yen for line in lines),
            sum(line.quantity for line in lines),
        )
        for line in lines:
            if count >= MAX_CSV_ROWS:
                raise ApplicationError(
                    422,
                    "EXPORT_LIMIT_EXCEEDED",
                    "CSVが上限を超えました。期間や商品を絞ってください。",
                )
            append(
                [
                    sale.id,
                    sale.version,
                    sale.sale_date,
                    line.line_id,
                    line.line_no,
                    line.product_id,
                    safe_text(line.product_code),
                    safe_text(line.product_name),
                    line.unit_price_yen,
                    line.quantity,
                    line.line_amount_yen,
                    sale.currency,
                ]
            )
            count += 1
    return CsvData(bytes(output), count, total.public())
