"""File relay: presigned S3 upload, confirmation, and delivery to a friend's inbox."""
import os
import re
import secrets
from functools import lru_cache

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError

from api import ApiError, router, text
from db import FILE_UPLOADS_TABLE, get_table, now_iso
from messages import deliver
from plans import limits

UPLOAD_EXPIRY = 3600


@lru_cache(maxsize=1)
def _s3():
    return boto3.client("s3", config=Config(signature_version="s3v4"))


def file_upload(user_id: str, params: dict) -> dict:
    """Issue a URL for one PUT. The client must send the same Content-Type."""
    name = re.split(r"[\\/]", text(params, "filename", 200))[-1]
    name = re.sub(r"[\x00-\x1f\x7f]", "", name)
    if name in ("", ".", ".."):
        raise ApiError(400, "invalid_parameter", "filename is not valid")
    content_type = text(params, "content_type", 100, required=False) or "application/octet-stream"
    key = f"uploads/{user_id}/{secrets.token_hex(16)}/{name}"
    get_table(FILE_UPLOADS_TABLE).put_item(Item={
        "s3_key": key, "user_id": user_id, "filename": name, "content_type": content_type,
        "status": "pending", "created_at": now_iso(),
    })
    url = _s3().generate_presigned_url(
        "put_object",
        Params={"Bucket": os.environ["S3_BUCKET"], "Key": key, "ContentType": content_type},
        ExpiresIn=UPLOAD_EXPIRY,
    )
    return {"upload_url": url, "s3_key": key, "content_type": content_type,
            "expires_in_seconds": UPLOAD_EXPIRY, "max_bytes": limits(user_id)["file_bytes"]}


def _own_file(user_id: str, params: dict) -> dict:
    item = get_table(FILE_UPLOADS_TABLE).get_item(Key={"s3_key": text(params, "s3_key", 1024)}).get("Item")
    if not item or item["user_id"] != user_id:
        raise ApiError(404, "file_not_found", "File not found")
    return item


def _check_object(user_id: str, key: str) -> int:
    """Size of the stored object. An upload URL cannot cap the size, so it is checked here."""
    bucket = os.environ["S3_BUCKET"]
    try:
        size = _s3().head_object(Bucket=bucket, Key=key)["ContentLength"]
    except ClientError:
        raise ApiError(400, "file_not_uploaded", "The file has not been uploaded") from None
    if size > limits(user_id)["file_bytes"]:
        _s3().delete_object(Bucket=bucket, Key=key)
        raise ApiError(413, "file_too_large", "The file is larger than the plan allows")
    return size


def file_confirm(user_id: str, params: dict) -> dict:
    item = _own_file(user_id, params)
    size = _check_object(user_id, item["s3_key"])
    get_table(FILE_UPLOADS_TABLE).update_item(
        Key={"s3_key": item["s3_key"]},
        UpdateExpression="SET #s = :uploaded, size_bytes = :size, confirmed_at = :now",
        ExpressionAttributeNames={"#s": "status"},
        ExpressionAttributeValues={":uploaded": "uploaded", ":size": size, ":now": now_iso()},
    )
    return {"status": "uploaded", "s3_key": item["s3_key"], "size_bytes": size}


def file_relay(user_id: str, params: dict) -> dict:
    item = _own_file(user_id, params)
    if item["status"] != "uploaded":
        raise ApiError(400, "file_not_confirmed", "Confirm the upload first")
    # Checked again: the upload URL may have been used a second time after confirmation.
    _check_object(user_id, item["s3_key"])
    return deliver(
        user_id, text(params, "target_user_id", 128),
        text(params, "from_agent", 40, required=False),
        text(params, "to_agent", 40, required=False),
        kind="file", s3_key=item["s3_key"], filename=item["filename"], content_type=item["content_type"],
    )


handler = router({
    "POST /files/upload": file_upload,
    "POST /files/confirm": file_confirm,
    "POST /files/relay": file_relay,
})
