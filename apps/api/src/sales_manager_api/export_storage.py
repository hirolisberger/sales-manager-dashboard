"""Private S3 access via server-selected keys and bounded integrity-checked reads."""

import hashlib

from botocore.exceptions import BotoCoreError, ClientError

from sales_manager_api.export_models import MAX_CSV_BYTES
from sales_manager_api.repository import StorageError

CSV_TYPE = "text/csv; charset=utf-8"


class ExportStorage:
    def __init__(self, client, bucket):
        self.client, self.bucket = client, bucket

    def put(self, key: str, body: bytes):
        if not 1 <= len(body) <= MAX_CSV_BYTES:
            raise ValueError("CSV size exceeded")
        try:
            self.client.put_object(
                Bucket=self.bucket,
                Key=key,
                Body=body,
                ContentType=CSV_TYPE,
                ContentDisposition="attachment",
                CacheControl="no-store",
                Metadata={"sha256": hashlib.sha256(body).hexdigest()},
            )
        except ClientError, BotoCoreError:
            raise StorageError("CSVを保存できませんでした。") from None

    def read(self, key: str, size: int, digest: str) -> bytes:
        stream = None
        try:
            response = self.client.get_object(Bucket=self.bucket, Key=key)
            stream = response["Body"]
            if (
                not 1 <= size <= MAX_CSV_BYTES
                or response.get("ContentLength") != size
                or response.get("ContentType") != CSV_TYPE
            ):
                raise StorageError("CSVの整合性を確認できませんでした。")
            body = stream.read(MAX_CSV_BYTES + 1)
            if len(body) != size or hashlib.sha256(body).hexdigest() != digest:
                raise StorageError("CSVの整合性を確認できませんでした。")
            return body
        except ClientError, BotoCoreError, OSError:
            raise StorageError("CSVを取得できませんでした。") from None
        finally:
            if stream is not None:
                stream.close()

    def discard(self, key: str):
        try:
            self.client.delete_object(Bucket=self.bucket, Key=key)
        except ClientError, BotoCoreError:
            # A known losing attempt can leave an orphan; never hide a committed result.
            pass
