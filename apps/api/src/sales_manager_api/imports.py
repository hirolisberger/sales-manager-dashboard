"""One DynamoDB transaction for all new sales, dedup IDs, history and response."""

from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from pydantic import ValidationError

from sales_manager_api.csv_imports import digest, source_hash, validate_csv
from sales_manager_api.errors import ApplicationError
from sales_manager_api.import_models import ImportCommit, ImportResult
from sales_manager_api.repository import StorageConflict, StorageError, Write
from sales_manager_api.sale_creation import creation_items, creation_snapshot
from sales_manager_api.sale_models import SaleCreate
from sales_manager_api.sales import calculate_amounts


class ImportService:
    def __init__(self, repo, *, actor="local-admin", clock=lambda: datetime.now(UTC)):
        self.repo, self.actor, self.clock = repo, actor, clock

    def _time(self):
        now = self.clock()
        if now.tzinfo is None:
            raise ValueError("Timezone-aware clock required")
        return now.astimezone(UTC)

    def preview(self, text):
        return validate_csv(
            self.repo, text, self._time().astimezone(ZoneInfo("Asia/Tokyo")).date()
        ).preview

    def _receipt(self, value, source):
        try:
            if type(value) is not dict or set(value) != set(ImportResult.model_fields):
                raise ValueError
            result = ImportResult.model_validate(value)
            if (
                str(UUID(result.import_id)) != result.import_id
                or result.source_sha256 != source
                or datetime.fromisoformat(result.imported_at).utcoffset()
                != timedelta(0)
                or len(result.items) != result.sale_count
                or result.created_sale_count + result.duplicate_sale_count
                != result.sale_count
                or sum(i.status == "created" for i in result.items)
                != result.created_sale_count
                or sum(i.row_count for i in result.items) != result.row_count
                or len({i.external_sale_id for i in result.items}) != len(result.items)
                or any(str(UUID(i.sale_id)) != i.sale_id for i in result.items)
                or (
                    result.created_sale_count == 0
                    and (result.amount_yen != 0 or result.quantity != 0)
                )
            ):
                raise ValueError
            return result.model_dump()
        except ValueError, TypeError, ValidationError:
            raise StorageError("取込結果の整合性を確認してください。") from None

    def _replay(self, key, fingerprint, source):
        record = self.repo.get(key)
        if record is None:
            return None
        if record.get("request_hash") != fingerprint:
            raise ApplicationError(
                409, "IDEMPOTENCY_CONFLICT", "要求キーを再利用できません。"
            )
        return self._receipt(record.get("response_body"), source)

    def commit(self, body: ImportCommit, key: str):
        source, _ = source_hash(body.csv_text)
        request = self.repo.key("REQUEST#" + self.actor, "KEY#" + key)
        fingerprint = digest(["POST", "/imports/sales", source, body.preview_hash])
        replay = self._replay(request, fingerprint, source)
        if replay is not None:
            return replay, True
        now = self._time()
        plan = validate_csv(
            self.repo, body.csv_text, now.astimezone(ZoneInfo("Asia/Tokyo")).date()
        )
        if not plan.preview["valid"]:
            raise ApplicationError(
                422, "CSV_INVALID", "CSVのエラーを修正して検証し直してください。"
            )
        if body.preview_hash != plan.preview["preview_hash"]:
            raise ApplicationError(
                409,
                "PREVIEW_CHANGED",
                "検証後に状態が変わりました。もう一度検証してください。",
            )
        stamp = now.isoformat().replace("+00:00", "Z")
        writes = []
        items = []
        for external, group in plan.groups.items():
            index_key = self.repo.key("CSV_IMPORT_IDS", "EXTERNAL#" + external)
            if external in plan.duplicates:
                old = plan.duplicates[external]
                sale_id = old["sale_id"]
                status = "duplicate"
                writes.append(
                    Write(
                        "check",
                        index_key,
                        "#f = :f AND #s = :s",
                        {"#f": "fingerprint", "#s": "sale_id"},
                        {":f": old["fingerprint"], ":s": sale_id},
                    )
                )
            else:
                values = SaleCreate(
                    sale_date=group["sale_date"],
                    lines=[
                        {
                            "product_id": plan.products[x["product_code"]]["id"],
                            "unit_price_yen": x["unit_price_yen"],
                            "quantity": x["quantity"],
                        }
                        for x in group["lines"]
                    ],
                )
                products = {p["id"]: p for p in plan.products.values()}
                amounts, total = calculate_amounts(values)
                sale = creation_snapshot(values, products, stamp, amounts, total)
                sale_id = sale["id"]
                status = "created"
                writes.extend(
                    Write("put", item, "attribute_not_exists(PK)")
                    for item in creation_items(self.repo, sale, self.actor)
                )
                writes.append(
                    Write(
                        "put",
                        {
                            **index_key,
                            "fingerprint": group["fingerprint"],
                            "sale_id": sale_id,
                        },
                        "attribute_not_exists(PK)",
                    )
                )
            items.append(
                {
                    "external_sale_id": external,
                    "sale_id": sale_id,
                    "status": status,
                    "row_count": len(group["lines"]),
                }
            )
        for product in plan.products.values():
            writes.append(
                Write(
                    "check",
                    self.repo.key("PRODUCTS", "PRODUCT#" + product["id"]),
                    "#v = :v AND #a = :a",
                    {"#v": "version", "#a": "is_active"},
                    {":v": product["version"], ":a": True},
                )
            )
        result = self._receipt(
            {
                "import_id": str(uuid4()),
                "source_sha256": source,
                "imported_at": stamp,
                **{
                    k: plan.preview[k]
                    for k in [
                        "row_count",
                        "sale_count",
                        "created_sale_count",
                        "duplicate_sale_count",
                        "amount_yen",
                        "quantity",
                    ]
                },
                "items": items,
            },
            source,
        )
        writes.append(
            Write(
                "put",
                {
                    **request,
                    "request_hash": fingerprint,
                    "response_status": 201,
                    "response_body": result,
                },
                "attribute_not_exists(PK)",
            )
        )
        try:
            self.repo.transact(writes)
        except StorageConflict:
            replay = self._replay(request, fingerprint, source)
            if replay is not None:
                return replay, True
            raise ApplicationError(
                409,
                "PREVIEW_CHANGED",
                "保存条件が変わりました。もう一度検証してください。",
            ) from None
        except StorageError:
            replay = self._replay(request, fingerprint, source)
            if replay is not None:
                return replay, True
            raise
        return result, False
