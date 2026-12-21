# Alpha Tross - Agent Family Handler
# Register agents, validate delegation paths, enforce cross-side relay rules.

import json
from db import get_db


def handle_register_agent(event, context):
    """Register an AI agent into the user's self-side pool."""
    user_id = event["user_id"]
    agent_name = event["agent_name"]
    provider = event["provider"]  # grok, gemini, chatgpt, etc.
    endpoint = event.get("endpoint")

    db = get_db()
    db.agents.update_one(
        {"user_id": user_id, "name": agent_name},
        {
            "$set": {
                "provider": provider,
                "endpoint": endpoint,
                "side": "self",
                "registered_at": __import__("datetime").datetime.utcnow(),
            }
        },
        upsert=True,
    )
    return {"statusCode": 200, "body": json.dumps({"status": "registered", "agent": agent_name})}


def handle_check_path(event, context):
    """Check whether a relay path between two agents is allowed.
    Self-side to self-side: allowed (delegation).
    Self-side to other-side: allowed (cross-side relay).
    Other-side to other-side: denied."""
    from_side = event["from_side"]
    to_side = event["to_side"]

    if from_side == "self" and to_side == "self":
        return {"statusCode": 200, "body": json.dumps({"allowed": True, "mode": "delegation"})}
    if from_side == "self" and to_side == "other":
        return {"statusCode": 200, "body": json.dumps({"allowed": True, "mode": "cross_side_relay"})}
    return {"statusCode": 403, "body": json.dumps({"allowed": False, "reason": "Same-side cross-user relay blocked"})}
