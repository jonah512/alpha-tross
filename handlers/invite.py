# Alpha Tross - Invite Link Handler
# Generate and consume one-time invite links for frictionless friend connections.

import json
import secrets
from datetime import datetime, timedelta
from db import get_db

INVITE_EXPIRY_HOURS = 72


def handle_create_invite(event, context):
    """Create a one-time invite link. Recipient opens it, relationship becomes connected immediately."""
    user_id = event["user_id"]
    target_hint = event.get("target_hint")  # optional: phone/email of intended recipient

    token = secrets.token_urlsafe(32)
    db = get_db()

    db.invites.insert_one({
        "token": token,
        "from_user": user_id,
        "target_hint_hash": __import__("hashlib").sha256(target_hint.encode()).hexdigest() if target_hint else None,
        "status": "active",
        "created_at": datetime.utcnow(),
        "expires_at": datetime.utcnow() + timedelta(hours=INVITE_EXPIRY_HOURS),
        "used_at": None,
        "used_by": None,
    })

    link = f"https://alpha-tross.app/invite/{token}"
    share_text = f"Join me on Alpha Tross - the AI-mediated social network: {link}"

    return {
        "statusCode": 200,
        "body": json.dumps({"link": link, "share_text": share_text, "expires_in_hours": INVITE_EXPIRY_HOURS}),
    }


def handle_use_invite(event, context):
    """Consume an invite link. Creates bidirectional connected friendship."""
    token = event["token"]
    user_id = event["user_id"]

    db = get_db()
    invite = db.invites.find_one({"token": token, "status": "active"})

    if not invite:
        return {"statusCode": 404, "body": json.dumps({"error": "Invite not found or expired"})}

    if invite["expires_at"] < datetime.utcnow():
        db.invites.update_one({"token": token}, {"$set": {"status": "expired"}})
        return {"statusCode": 410, "body": json.dumps({"error": "Invite expired"})}

    if str(invite["from_user"]) == user_id:
        return {"statusCode": 400, "body": json.dumps({"error": "Cannot use your own invite"})}

    # Mark invite used
    db.invites.update_one(
        {"token": token},
        {"$set": {"status": "used", "used_at": datetime.utcnow(), "used_by": user_id}},
    )

    # Create bidirectional connected friendship
    db.friendships.update_one(
        {"from_user": invite["from_user"], "to_user": user_id},
        {"$set": {"status": "connected", "via": "invite", "connected_at": datetime.utcnow()}},
        upsert=True,
    )
    db.friendships.update_one(
        {"from_user": user_id, "to_user": invite["from_user"]},
        {"$set": {"status": "connected", "via": "invite", "connected_at": datetime.utcnow()}},
        upsert=True,
    )

    return {"statusCode": 200, "body": json.dumps({"status": "connected", "friend": str(invite["from_user"])})}
