"""S3 before atomic metadata+first-response commit; replay avoids regeneration."""

import hashlib
import json
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from pydantic import ValidationError

from sales_manager_api.csv_exports import generate_csv
from sales_manager_api.errors import ApplicationError
from sales_manager_api.export_models import ExportJob, ExportRequest
from sales_manager_api.export_storage import ExportStorage
from sales_manager_api.reports import ReportQuery, ReportReader
from sales_manager_api.repository import (
    DynamoRepository,
    StorageConflict,
    StorageError,
    Write,
)


@dataclass(frozen=True)
class ExportResult:
    body: dict
    replayed: bool = False


class ExportService:
    def __init__(
        self,
        repo: DynamoRepository,
        storage: ExportStorage,
        *,
        clock=lambda: datetime.now(UTC),
        actor="local-admin",
    ):
        self.repo, self.storage, self.clock, self.actor = repo, storage, clock, actor

    def _receipt(self, body):
        try:
            if type(body) is not dict or set(body) != set(ExportJob.model_fields):
                raise ValueError
            job = ExportJob.model_validate(body)
            created = datetime.fromisoformat(job.created_at)
            completed = datetime.fromisoformat(job.completed_at)
            expires = datetime.fromisoformat(job.expires_at)
            if (
                str(UUID(job.job_id)) != job.job_id
                or job.filename != f"sales-{job.job_id}.csv"
                or job.download_url != f"/exports/{job.job_id}/download"
                or created.utcoffset() != timedelta(0)
                or completed.utcoffset() != timedelta(0)
                or expires.utcoffset() != timedelta(0)
                or expires - completed != timedelta(hours=24)
                or created > completed
                or (
                    job.sale_count == 0
                    and (job.row_count != 0 or job.amount_yen != 0 or job.quantity != 0)
                )
                or not job.sale_count <= job.row_count <= job.quantity
            ):
                raise ValueError
            return job.model_dump(exclude_none=True)
        except ValidationError, ValueError, TypeError, ApplicationError:
            raise StorageError("CSV情報の整合性を確認できませんでした。") from None

    def _replay(self, key, fingerprint):
        record = self.repo.get(key)
        if record is None:
            return None
        if record.get("request_hash") != fingerprint:
            raise ApplicationError(
                409, "IDEMPOTENCY_CONFLICT", "要求キーを再利用できません。"
            )
        return ExportResult(self._receipt(record.get("response_body")), True)

    def _time(self):
        now = self.clock()
        if now.tzinfo is None:
            raise ValueError("Timezone-aware server clock required")
        return now.astimezone(UTC)

    def create(self, criteria: ExportRequest, request_key: str):
        body = criteria.criteria()
        key = self.repo.key(f"REQUEST#{self.actor}", f"KEY#{request_key}")
        fingerprint = hashlib.sha256(
            json.dumps(
                ["POST", "/exports/sales", body, None],
                sort_keys=True,
                separators=(",", ":"),
                ensure_ascii=False,
            ).encode()
        ).hexdigest()
        replay = self._replay(key, fingerprint)
        if replay is not None:
            return replay
        created = self._time()
        data = generate_csv(
            ReportReader(self.repo), ReportQuery.parse(body, temporal=False)
        )
        job_id, attempt = str(uuid4()), str(uuid4())
        store = self.repo.prefix.removeprefix("STORE#").removesuffix("#")
        object_key = f"exports/{store}/{job_id}/{attempt}.csv"
        self.storage.put(object_key, data.body)
        completed = self._time()

        def stamp(x):
            return x.isoformat().replace("+00:00", "Z")

        receipt = self._receipt(
            {
                **data.totals,
                "job_id": job_id,
                "status": "completed",
                "criteria": body,
                "created_at": stamp(created),
                "completed_at": stamp(completed),
                "expires_at": stamp(completed + timedelta(hours=24)),
                "download_url": f"/exports/{job_id}/download",
                "filename": f"sales-{job_id}.csv",
                "row_count": data.row_count,
                "byte_size": len(data.body),
                "sha256": hashlib.sha256(data.body).hexdigest(),
            }
        )
        writes = [
            Write(
                "put",
                {
                    **self.repo.key("EXPORTS", "JOB#" + job_id),
                    "receipt": receipt,
                    "object_key": object_key,
                    "actor_id": self.actor,
                },
                "attribute_not_exists(PK)",
            ),
            Write(
                "put",
                {
                    **key,
                    "request_hash": fingerprint,
                    "response_status": 201,
                    "response_body": receipt,
                },
                "attribute_not_exists(PK)",
            ),
        ]
        try:
            self.repo.transact(writes)
        except StorageConflict:
            self.storage.discard(object_key)
            replay = self._replay(key, fingerprint)
            if replay is not None:
                return replay
            raise ApplicationError(
                503, "TEMPORARILY_UNAVAILABLE", "CSVを作成し直してください。"
            ) from None
        except StorageError:
            # The commit might have succeeded. Do not remove its S3 object.
            replay = self._replay(key, fingerprint)
            if replay is not None:
                if replay.body["job_id"] != job_id:
                    self.storage.discard(object_key)
                return replay
            raise
        return ExportResult(receipt)

    def _record(self, job_id):
        record = self.repo.get(self.repo.key("EXPORTS", "JOB#" + job_id))
        if record is None or record.get("actor_id") != self.actor:
            raise ApplicationError(404, "EXPORT_NOT_FOUND", "CSV情報が見つかりません。")
        receipt = self._receipt(record.get("receipt"))
        store = self.repo.prefix.removeprefix("STORE#").removesuffix("#")
        pattern = (
            rf"exports/{re.escape(store)}/{re.escape(job_id)}/[0-9a-f-]{{36}}\.csv"
        )
        if receipt["job_id"] != job_id or not re.fullmatch(
            pattern, record.get("object_key", "")
        ):
            raise StorageError("CSV保存先の整合性を確認できませんでした。")
        if self._time() >= datetime.fromisoformat(receipt["expires_at"]):
            raise ApplicationError(
                410,
                "EXPORT_EXPIRED",
                "CSVの取得期限が過ぎました。新しく出力してください。",
            )
        return receipt, record["object_key"]

    def get(self, job_id):
        return self._record(job_id)[0]

    def download(self, job_id):
        receipt, key = self._record(job_id)
        return receipt, self.storage.read(key, receipt["byte_size"], receipt["sha256"])
