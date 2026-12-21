# Alpha Tross - File Relay Layer
# S3 presigned URL upload, confirmation, and cross-agent relay

import os
import json
import boto3
import hashlib
from datetime import datetime, timedelta

from privacy_gate import check_access
from db import get_db

S3_BUCKET = os.environ.get("S3_BUCKET", "alpha-tross-files")
PRESIGN_EXPIRY = 3600  # 1 hour for upload
DOWNLOAD_EXPIRY = 86400  # 24 hours for relayed download links

s3 = boto3.client("s3")


def handle_upload(event, context):
    """Issue a presigned S3 URL for file upload. Privacy gate checked first."""
    user_id = event["user_id"]
    filename = event["filename"]
    content_type = event.get("content_type", "application/octet-stream")
    target_user_id = event.get("target_user_id")

    # Privacy gate: if targeting another user, relationship must be connected
    if target_user_id:
        gate = check_access(user_id, target_user_id, "file_upload")
        if not gate["allowed"]:
            return {"statusCode": 403, "body": json.dumps({"error": gate["reason"]})}

    key = f"uploads/{user_id}/{datetime.utcnow().isoformat()}/{filename}"
    presigned = s3.generate_presigned_url(
        "put_object",
        Params={"Bucket": S3_BUCKET, "Key": key, "ContentType": content_type},
        ExpiresIn=PRESIGN_EXPIRY,
    )

    # Record pending upload in MongoDB
    db = get_db()
    db.file_uploads.insert_one({
        "user_id": user_id,
        "target_user_id": target_user_id,
        "s3_key": key,
        "filename": filename,
        "content_type": content_type,
        "status": "pending",
        "created_at": datetime.utcnow(),
        "expires_at": datetime.utcnow() + timedelta(seconds=PRESIGN_EXPIRY),
    })

    return {
        "statusCode": 200,
        "body": json.dumps({"upload_url": presigned, "s3_key": key}),
    }


def handle_confirm(event, context):
    """Confirm upload completed; verify object exists in S3."""
    user_id = event["user_id"]
    s3_key = event["s3_key"]

    db = get_db()
    record = db.file_uploads.find_one({"s3_key": s3_key, "user_id": user_id, "status": "pending"})
    if not record:
        return {"statusCode": 404, "body": json.dumps({"error": "Upload record not found"})}

    try:
        s3.head_object(Bucket=S3_BUCKET, Key=s3_key)
    except Exception:
        return {"statusCode": 400, "body": json.dumps({"error": "Object not found in S3"})}

    db.file_uploads.update_one(
        {"_id": record["_id"]},
        {"$set": {"status": "uploaded", "confirmed_at": datetime.utcnow()}},
    )
    return {"statusCode": 200, "body": json.dumps({"status": "uploaded", "s3_key": s3_key})}


def handle_relay(event, context):
    """Relay a file reference (not bytes) to the target user's AI agent.
    Only a 24-hour presigned download link is sent."""
    user_id = event["user_id"]
    target_user_id = event["target_user_id"]
    s3_key = event["s3_key"]

    gate = check_access(user_id, target_user_id, "file_relay")
    if not gate["allowed"]:
        return {"statusCode": 403, "body": json.dumps({"error": gate["reason"]})}

    db = get_db()
    record = db.file_uploads.find_one({"s3_key": s3_key, "user_id": user_id, "status": "uploaded"})
    if not record:
        return {"statusCode": 404, "body": json.dumps({"error": "File not found or not confirmed"})}

    download_url = s3.generate_presigned_url(
        "get_object",
        Params={"Bucket": S3_BUCKET, "Key": s3_key},
        ExpiresIn=DOWNLOAD_EXPIRY,
    )

    # Fetch target's registered AI endpoint
    target = db.users.find_one({"_id": target_user_id})
    ai_endpoint = target.get("ai_endpoint")
    if not ai_endpoint:
        return {"statusCode": 400, "body": json.dumps({"error": "Target has no AI endpoint registered"})}

    # Push reference-only payload to target AI (implementation depends on provider SDK)
    payload = {
        "type": "file_relay",
        "from_user": user_id,
        "filename": record["filename"],
        "content_type": record["content_type"],
        "download_url": download_url,
        "expires_in_hours": 24,
    }
    # ai_client.post(ai_endpoint, payload)  -- provider-specific call

    db.file_relays.insert_one({
        "from_user": user_id,
        "to_user": target_user_id,
        "s3_key": s3_key,
        "relayed_at": datetime.utcnow(),
        "download_expires_at": datetime.utcnow() + timedelta(seconds=DOWNLOAD_EXPIRY),
    })

    return {"statusCode": 200, "body": json.dumps({"status": "relayed", "expires_in_hours": 24})}
