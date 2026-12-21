# Alpha Tross - Question Relay Handler
# Cross-side relay with privacy gate and agent family validation.

import json
from privacy_gate import check_access
from agent_family import validate_relay_path
from db import get_db


def handle_relay(event, context):
    """Relay a question from the user's agent to a friend's AI agent.
    Enforces: cross-side only, connected relationship, per-request consent for quota sharing."""
    user_id = event["user_id"]
    from_agent = event["from_agent"]
    to_user_id = event["to_user_id"]
    to_agent = event["to_agent"]
    message = event["message"]
    quota_share = event.get("quota_share", False)

    # Agent family guard: cross-side only for relay
    path_check = validate_relay_path(user_id, from_agent, to_user_id, to_agent)
    if not path_check["allowed"]:
        return {"statusCode": 403, "body": json.dumps({"error": path_check["reason"]})}

    # Privacy gate: relationship must be connected
    gate = check_access(user_id, to_user_id, "relay")
    if not gate["allowed"]:
        return {"statusCode": 403, "body": json.dumps({"error": gate["reason"]})}

    db = get_db()

    # Quota sharing requires per-request consent from the target user
    if quota_share:
        consent = db.quota_consents.find_one(
            {"from_user": user_id, "to_user": to_user_id, "request_id": event.get("request_id")}
        )
        if not consent or consent["status"] != "accepted":
            # Create pending consent request for target user
            db.quota_requests.insert_one({
                "from_user": user_id,
                "to_user": to_user_id,
                "from_agent": from_agent,
                "to_agent": to_agent,
                "message_preview": message[:100],
                "status": "pending_consent",
                "created_at": __import__("datetime").datetime.utcnow(),
            })
            return {
                "statusCode": 202,
                "body": json.dumps({"status": "awaiting_consent", "message": "Target user must accept quota sharing for this request"}),
            }

    # Fetch target's AI endpoint
    target = db.users.find_one({"_id": to_user_id})
    ai_endpoint = target.get("ai_endpoint")
    if not ai_endpoint:
        return {"statusCode": 400, "body": json.dumps({"error": "Target has no AI endpoint"})}

    # Log relay
    db.relays.insert_one({
        "from_user": user_id,
        "from_agent": from_agent,
        "to_user": to_user_id,
        "to_agent": to_agent,
        "message": message,
        "quota_share": quota_share,
        "relayed_at": __import__("datetime").datetime.utcnow(),
    })

    # Push to target AI (provider-specific implementation)
    # ai_client.post(ai_endpoint, {"type": "relay", "from": user_id, "message": message})

    return {"statusCode": 200, "body": json.dumps({"status": "relayed"})}
