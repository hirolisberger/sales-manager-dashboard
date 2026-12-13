"""Shared new-sale snapshots and initial history for HTTP and CSV registration."""

from uuid import uuid4

from sales_manager_api.sale_models import Sale, SaleCreate


def creation_snapshot(
    body: SaleCreate, products: dict, timestamp: str, amounts: list[int], total: int
):
    return Sale.model_validate(
        {
            "id": str(uuid4()),
            "sale_date": body.sale_date,
            "currency": "JPY",
            "status": "confirmed",
            "version": 1,
            "total_amount_yen": total,
            "created_at": timestamp,
            "updated_at": timestamp,
            "lines": [
                {
                    **line.model_dump(),
                    "line_id": str(uuid4()),
                    "line_no": i + 1,
                    "product_code": products[line.product_id]["code"],
                    "product_name": products[line.product_id]["name"],
                    "line_amount_yen": amounts[i],
                }
                for i, line in enumerate(body.lines)
            ],
        }
    ).model_dump()


def creation_items(repo, sale, actor):
    sale_id = sale["id"]
    revision = {
        "sale_id": sale_id,
        "version": 1,
        "operation": "created",
        "actor_id": actor,
        "occurred_at": sale["created_at"],
        "reason": None,
        "before": None,
        "after": sale,
    }
    return [
        {**repo.key("SALE#" + sale_id, "CURRENT"), **sale},
        {**repo.key("SALE#" + sale_id, "REV#0000000001"), **revision},
        {**repo.key("DAY#" + sale["sale_date"], "SALE#" + sale_id), **sale},
    ]
