"""Bounded validation with no writes; canonical business IDs survive file changes."""

import csv
import hashlib
import io
import json
import re
from dataclasses import dataclass
from datetime import date
from uuid import UUID

from pydantic import ValidationError

from sales_manager_api.errors import ApplicationError
from sales_manager_api.import_models import (
    COLUMNS,
    MAX_IMPORT_BYTES,
    MAX_IMPORT_ROWS,
    MAX_IMPORT_SALES,
    ImportPreview,
)
from sales_manager_api.product_models import Product
from sales_manager_api.repository import StorageError
from sales_manager_api.sale_models import MAX_AMOUNT


def digest(value):
    return hashlib.sha256(
        json.dumps(
            value, sort_keys=True, separators=(",", ":"), ensure_ascii=False
        ).encode()
    ).hexdigest()


def source_hash(text):
    try:
        encoded = text.encode("utf-8")
    except UnicodeError:
        raise ApplicationError(
            422, "INVALID_ENCODING", "CSVはUTF-8で保存してください。"
        ) from None
    return hashlib.sha256(encoded).hexdigest(), len(encoded)


@dataclass
class ImportPlan:
    preview: dict
    groups: dict
    products: dict
    duplicates: dict


def validate_csv(repo, text: str, today: date):
    source, size = source_hash(text)
    errors = []
    truncated = False
    groups = {}
    products = {}
    duplicates = {}

    def issue(row, column, code, message):
        nonlocal truncated
        if len(errors) < 50:
            errors.append(
                {
                    "row": min(row, 22),
                    "column": column,
                    "code": code,
                    "message": message,
                }
            )
        else:
            truncated = True

    def failed():
        return ImportPlan(
            ImportPreview(
                valid=False,
                source_sha256=source,
                preview_hash=None,
                row_count=0,
                sale_count=0,
                created_sale_count=0,
                duplicate_sale_count=0,
                amount_yen=0,
                quantity=0,
                errors=errors,
                errors_truncated=truncated,
                groups=[],
            ).model_dump(),
            {},
            {},
            {},
        )

    if size > MAX_IMPORT_BYTES:
        issue(1, "file", "FILE_LIMIT", "CSVは64KiB以内にしてください。")
        return failed()
    try:
        reader = csv.reader(
            io.StringIO(text.removeprefix("\ufeff"), newline=""), strict=True
        )
        if next(reader, None) != list(COLUMNS):
            issue(
                1,
                "file",
                "INVALID_HEADER",
                "取込テンプレートの5列を順番どおり指定してください。",
            )
            return failed()
        rows = []
        for number, row in enumerate(reader, 2):
            if number > MAX_IMPORT_ROWS + 1:
                issue(number, "file", "ROW_LIMIT", "1回の取込は20明細以内です。")
                return failed()
            if len(row) != 5:
                issue(number, "file", "COLUMN_COUNT", "各行に5列を指定してください。")
                continue
            values = dict(zip(COLUMNS, row))
            rows.append((number, values))
            if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", values["external_sale_id"]):
                issue(
                    number,
                    "external_sale_id",
                    "INVALID_ID",
                    "取込元売上IDは半角英数字・ハイフン・下線の1〜64文字です。",
                )
            try:
                if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", values["sale_date"]):
                    raise ValueError
                day = date.fromisoformat(values["sale_date"])
                if day > today:
                    issue(
                        number,
                        "sale_date",
                        "FUTURE_DATE",
                        "計上日は日本時間の本日以前にしてください。",
                    )
            except ValueError:
                issue(
                    number,
                    "sale_date",
                    "INVALID_DATE",
                    "計上日は実在するYYYY-MM-DDの日付にしてください。",
                )
            if not re.fullmatch(r"[A-Z0-9][A-Z0-9_-]{0,31}", values["product_code"]):
                issue(
                    number,
                    "product_code",
                    "INVALID_CODE",
                    "商品コードの形式を確認してください。",
                )
            for field, lower, upper in [
                ("unit_price_yen", 0, 9_999_999),
                ("quantity", 1, 9999),
            ]:
                value = values[field]
                if (
                    not re.fullmatch(r"0|[1-9][0-9]{0,7}", value)
                    or not lower <= int(value) <= upper
                ):
                    issue(
                        number,
                        field,
                        "INVALID_INTEGER",
                        "税込単価は0〜9999999、数量は1〜9999の半角整数です。",
                    )
        if not rows:
            issue(2, "file", "EMPTY_DATA", "1明細以上を指定してください。")
    except csv.Error:
        issue(1, "file", "INVALID_CSV", "CSVの引用符や改行を確認してください。")
        return failed()
    if errors:
        return failed()
    for row, values in rows:
        external = values["external_sale_id"]
        if external not in groups:
            if len(groups) >= MAX_IMPORT_SALES:
                issue(
                    row, "external_sale_id", "SALE_LIMIT", "1回の取込は5売上以内です。"
                )
                return failed()
            groups[external] = {
                "sale_date": values["sale_date"],
                "lines": [],
                "rows": [],
            }
        group = groups[external]
        if group["sale_date"] != values["sale_date"]:
            issue(
                row,
                "sale_date",
                "DATE_CONFLICT",
                "同じ取込元売上IDの計上日をそろえてください。",
            )
        group["lines"].append(
            {
                "product_code": values["product_code"],
                "unit_price_yen": int(values["unit_price_yen"]),
                "quantity": int(values["quantity"]),
            }
        )
        group["rows"].append(row)
    for external, group in groups.items():
        group["fingerprint"] = digest([external, group["sale_date"], group["lines"]])
        amount = sum(
            line["unit_price_yen"] * line["quantity"] for line in group["lines"]
        )
        if amount > MAX_AMOUNT:
            issue(
                group["rows"][0],
                "unit_price_yen",
                "AMOUNT_LIMIT",
                "1売上の合計は9999999999円以下です。",
            )
        record = repo.get(repo.key("CSV_IMPORT_IDS", "EXTERNAL#" + external))
        if record is not None:
            try:
                if (
                    not isinstance(record.get("fingerprint"), str)
                    or not re.fullmatch("[0-9a-f]{64}", record["fingerprint"])
                    or str(UUID(record["sale_id"])) != record["sale_id"]
                ):
                    raise ValueError
            except KeyError, ValueError, TypeError:
                raise StorageError("取込済み情報の整合性を確認してください。") from None
            if record["fingerprint"] != group["fingerprint"]:
                issue(
                    group["rows"][0],
                    "external_sale_id",
                    "EXTERNAL_ID_CONFLICT",
                    "登録済みの取込元売上IDと内容が異なります。",
                )
            duplicates[external] = record
            continue
        for line, row in zip(group["lines"], group["rows"]):
            code = line["product_code"]
            if code not in products:
                index = repo.get(repo.key("PRODUCT_CODES", "CODE#" + code))
                item = None
                if index is not None:
                    try:
                        pid = index["product_id"]
                        if str(UUID(pid)) != pid:
                            raise ValueError
                        raw = repo.get(repo.key("PRODUCTS", "PRODUCT#" + pid))
                        if raw is not None:
                            item = Product.model_validate(
                                {k: v for k, v in raw.items() if k not in {"PK", "SK"}}
                            ).model_dump()
                            if item["id"] != pid or item["code"] != code:
                                raise ValueError
                    except ValueError, TypeError, KeyError, ValidationError:
                        raise StorageError(
                            "商品情報の整合性を確認してください。"
                        ) from None
                products[code] = item
            product = products[code]
            if product is None:
                issue(
                    row,
                    "product_code",
                    "PRODUCT_NOT_FOUND",
                    "商品コードを先に登録してください。",
                )
            elif not product["is_active"]:
                issue(
                    row,
                    "product_code",
                    "PRODUCT_INACTIVE",
                    "無効な商品は新しく取り込めません。",
                )
    if errors:
        return failed()
    created = [g for e, g in groups.items() if e not in duplicates]
    public_groups = [
        {
            "external_sale_id": e,
            "sale_date": g["sale_date"],
            "row_count": len(g["lines"]),
            "amount_yen": sum(x["unit_price_yen"] * x["quantity"] for x in g["lines"]),
            "is_duplicate": e in duplicates,
        }
        for e, g in groups.items()
    ]
    token = digest([source, groups, products, duplicates])
    preview = ImportPreview(
        valid=True,
        source_sha256=source,
        preview_hash=token,
        row_count=len(rows),
        sale_count=len(groups),
        created_sale_count=len(created),
        duplicate_sale_count=len(duplicates),
        amount_yen=sum(
            x["unit_price_yen"] * x["quantity"] for g in created for x in g["lines"]
        ),
        quantity=sum(x["quantity"] for g in created for x in g["lines"]),
        errors=[],
        errors_truncated=False,
        groups=public_groups,
    ).model_dump()
    return ImportPlan(preview, groups, products, duplicates)
