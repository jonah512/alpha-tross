"""Agent family rules: which agent may speak to which."""
from boto3.dynamodb.conditions import Key

from db import AGENTS_TABLE, get_table, query


def side_rule(from_side: str, to_side: str) -> dict:
    """Your own agents may delegate to each other, or speak to a friend's side."""
    if from_side == "self" and to_side == "self":
        return {"allowed": True, "mode": "delegation"}
    if from_side == "self" and to_side == "other":
        return {"allowed": True, "mode": "cross_side_relay"}
    return {"allowed": False, "reason": "same_side_cross_user_blocked"}


def is_registered(user_id: str, agent_name: str) -> bool:
    return "Item" in get_table(AGENTS_TABLE).get_item(Key={"user_id": user_id, "agent_name": agent_name})


def agent_names(user_id: str) -> list[str]:
    return [a["agent_name"] for a in query(AGENTS_TABLE, KeyConditionExpression=Key("user_id").eq(user_id))]


def validate_relay_path(from_user: str, from_agent: str | None, to_user: str, to_agent: str | None) -> dict:
    """Return {allowed, reason}. A missing agent name means the person, or any of their agents."""
    if from_agent and not is_registered(from_user, from_agent):
        return {"allowed": False, "reason": "from_agent_not_registered"}
    if to_agent and not is_registered(to_user, to_agent):
        return {"allowed": False, "reason": "to_agent_not_registered"}
    return {"allowed": True, "reason": "same_user_delegation" if from_user == to_user else "cross_side_ok"}
