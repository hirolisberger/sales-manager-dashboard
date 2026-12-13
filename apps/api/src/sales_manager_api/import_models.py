"""Small all-or-nothing CSV imports with a separate validation step."""

from typing import Literal

from pydantic import Field

from sales_manager_api.schemas import ApiModel

MAX_IMPORT_BYTES = 65536
MAX_IMPORT_ROWS = 20
MAX_IMPORT_SALES = 5
COLUMNS = (
    "external_sale_id",
    "sale_date",
    "product_code",
    "unit_price_yen",
    "quantity",
)


class ImportInput(ApiModel):
    csv_text: str = Field(min_length=1, max_length=65536)


class ImportCommit(ImportInput):
    preview_hash: str = Field(pattern=r"^[0-9a-f]{64}$")


class ImportIssue(ApiModel):
    row: int = Field(ge=1, le=22)
    column: Literal[
        "file",
        "external_sale_id",
        "sale_date",
        "product_code",
        "unit_price_yen",
        "quantity",
    ]
    code: str
    message: str


class ImportGroup(ApiModel):
    external_sale_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    sale_date: str
    row_count: int = Field(ge=1, le=20)
    amount_yen: int = Field(ge=0, le=9_999_999_999)
    is_duplicate: bool


class ImportPreview(ApiModel):
    valid: bool
    source_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    preview_hash: str | None
    row_count: int = Field(ge=0, le=20)
    sale_count: int = Field(ge=0, le=5)
    created_sale_count: int = Field(ge=0, le=5)
    duplicate_sale_count: int = Field(ge=0, le=5)
    amount_yen: int = Field(ge=0, le=49_999_999_995)
    quantity: int = Field(ge=0, le=199980)
    errors: list[ImportIssue] = Field(max_length=50)
    errors_truncated: bool
    groups: list[ImportGroup] = Field(max_length=5)


class ImportItem(ApiModel):
    external_sale_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    sale_id: str
    status: Literal["created", "duplicate"]
    row_count: int = Field(ge=1, le=20)


class ImportResult(ApiModel):
    import_id: str
    source_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    imported_at: str
    row_count: int = Field(ge=1, le=20)
    sale_count: int = Field(ge=1, le=5)
    created_sale_count: int = Field(ge=0, le=5)
    duplicate_sale_count: int = Field(ge=0, le=5)
    amount_yen: int = Field(ge=0, le=49_999_999_995)
    quantity: int = Field(ge=0, le=199980)
    items: list[ImportItem] = Field(min_length=1, max_length=5)
