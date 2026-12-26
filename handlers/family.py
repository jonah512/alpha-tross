"""The user's own AI agents, and which paths between agents are allowed."""
from boto3.dynamodb.conditions import Key

from agent_family import is_registered, side_rule
from api import ApiError, router, text
from db import AGENTS_TABLE, get_table, now_iso, query
from plans import limits

PROVIDERS = ("claude", "chatgpt", "gemini", "grok", "other")


def list_agents(user_id: str, params: dict) -> dict:
    agents = query(AGENTS_TABLE, KeyConditionExpression=Key("user_id").eq(user_id))
    return {"agents": [{k: a.get(k) for k in ("agent_name", "provider", "registered_at")} for a in agents]}


def register_agent(user_id: str, params: dict) -> dict:
    name = text(params, "agent_name", 40)
    provider = text(params, "provider", 20).lower()
    if provider not in PROVIDERS:
        raise ApiError(400, "invalid_parameter", f"provider must be one of: {', '.join(PROVIDERS)}")
    if not is_registered(user_id, name):
        if len(list_agents(user_id, {})["agents"]) >= limits(user_id)["agents"]:
            raise ApiError(403, "agent_limit_reached", "The agent limit of the plan has been reached")
    get_table(AGENTS_TABLE).put_item(Item={
        "user_id": user_id, "agent_name": name, "provider": provider, "registered_at": now_iso(),
    })
    return {"status": "registered", "agent_name": name, "provider": provider}


def remove_agent(user_id: str, params: dict) -> dict:
    get_table(AGENTS_TABLE).delete_item(Key={"user_id": user_id, "agent_name": text(params, "agent_name", 40)})
    return {"status": "removed"}


def check_agent_path(user_id: str, params: dict) -> dict:
    sides = [text(params, name, 10) for name in ("from_side", "to_side")]
    if any(side not in ("self", "other") for side in sides):
        raise ApiError(400, "invalid_parameter", "from_side and to_side must be self or other")
    return side_rule(*sides)


handler = router({
    "GET /agents": list_agents,
    "POST /agents": register_agent,
    "POST /agents/remove": remove_agent,
    "POST /agents/path": check_agent_path,
})
