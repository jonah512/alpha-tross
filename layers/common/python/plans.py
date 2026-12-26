"""Plan limits and monthly relay usage."""
from datetime import datetime, timezone

from db import QUOTA_TABLE, get_table
from users import get_user

UNLIMITED = 1_000_000
MB = 1024 * 1024

PLANS = {
    "free": {"agents": 2, "friends": 10, "relays": 100, "file_bytes": 100 * MB},
    "pro": {"agents": UNLIMITED, "friends": UNLIMITED, "relays": 1000, "file_bytes": 5 * 1024 * MB},
    "business": {"agents": UNLIMITED, "friends": UNLIMITED, "relays": 10000, "file_bytes": 50 * 1024 * MB},
}


def plan_of(user_id: str) -> str:
    plan = (get_user(user_id) or {}).get("plan", "free")
    return plan if plan in PLANS else "free"


def limits(user_id: str) -> dict:
    return PLANS[plan_of(user_id)]


def _usage_key(user_id: str) -> dict:
    return {"request_id": f"usage#{user_id}#{datetime.now(timezone.utc):%Y-%m}"}


def relays_used(user_id: str) -> int:
    item = get_table(QUOTA_TABLE).get_item(Key=_usage_key(user_id)).get("Item")
    return int(item["relays"]) if item else 0


def charge_relay(user_id: str) -> dict:
    """Transaction item that uses one relay, and fails when the monthly limit is reached."""
    return {"Update": {
        "TableName": QUOTA_TABLE,
        "Key": _usage_key(user_id),
        "UpdateExpression": "ADD relays :one",
        "ConditionExpression": "attribute_not_exists(relays) OR relays < :limit",
        "ExpressionAttributeValues": {":one": 1, ":limit": limits(user_id)["relays"]},
    }}
