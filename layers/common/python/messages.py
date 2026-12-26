"""Message delivery.

A relay is stored in the recipient's inbox, and their assistant (or the web app) collects it.
If it names an agent with a webhook, handlers/notify.py then tells that agent.
"""
import secrets

from agent_family import validate_relay_path
from api import ApiError
from db import MESSAGES_TABLE, now_iso, transact
from plans import charge_relay
from privacy_gate import check_access

QUOTA_ERROR = ApiError(429, "relay_limit_reached", "The monthly relay limit has been reached")


def deliver(from_user: str, to_user: str, from_agent: str | None, to_agent: str | None,
            quota_share: bool = False, **content) -> dict:
    """Check the rules, then store the message and charge for it in one transaction.

    With `quota_share` the recipient pays. The message is then held, unread and uncharged,
    until the recipient accepts this particular request.
    """
    gate = check_access(from_user, to_user, "relay")
    if not gate["allowed"]:
        raise ApiError(403, gate["reason"], "You are not connected with this person")
    path = validate_relay_path(from_user, from_agent, to_user, to_agent)
    if not path["allowed"]:
        raise ApiError(400, path["reason"], "That agent is not registered")

    delegation = from_user == to_user
    held = quota_share and not delegation
    created_at = now_iso()
    item = {
        "to_user": to_user,
        "message_id": f"{created_at}-{secrets.token_hex(4)}",
        "from_user": from_user,
        "from_agent": from_agent,
        "to_agent": to_agent,
        "status": "awaiting_consent" if held else "delivered",
        "read": False,
        "created_at": created_at,
        **content,
    }
    writes = [{"Put": {"TableName": MESSAGES_TABLE, "Item": {k: v for k, v in item.items() if v is not None}}}]
    if not held and not delegation:  # delegation between your own agents is free
        writes.append(charge_relay(from_user))
    if transact(writes) is not None:
        raise QUOTA_ERROR
    return {"status": item["status"], "message_id": item["message_id"]}
