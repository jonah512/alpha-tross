"""The signed-in user's own profile, plan and usage."""
from boto3.dynamodb.conditions import Key

from api import router, text
from db import AGENTS_TABLE, USERS_TABLE, get_table, query
from plans import UNLIMITED, limits, plan_of, relays_used
from privacy_gate import connected_ids
from users import get_user


def get_profile(user_id: str, params: dict) -> dict:
    allowed = limits(user_id)
    used = {
        "agents": len(query(AGENTS_TABLE, KeyConditionExpression=Key("user_id").eq(user_id))),
        "friends": len(connected_ids(user_id)),
        "relays": relays_used(user_id),
    }
    return {
        "user_id": user_id,
        "display_name": (get_user(user_id) or {}).get("display_name"),
        "plan": plan_of(user_id),
        "usage": {
            name: {"used": count, "limit": None if allowed[name] == UNLIMITED else allowed[name]}
            for name, count in used.items()
        },
    }


def update_profile(user_id: str, params: dict) -> dict:
    get_table(USERS_TABLE).update_item(
        Key={"user_id": user_id},
        UpdateExpression="SET display_name = :name",
        ExpressionAttributeValues={":name": text(params, "display_name", 50)},
    )
    return get_profile(user_id, {})


handler = router({"GET /me": get_profile, "PUT /me": update_profile})
