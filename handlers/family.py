"""The user's own AI agents, and which paths between agents are allowed."""
from urllib.parse import urlsplit

from boto3.dynamodb.conditions import Key

from agent_family import is_registered, side_rule
from api import ApiError, router, text
from db import AGENTS_TABLE, get_table, now_iso, query
from plans import limits

PROVIDERS = ("claude", "chatgpt", "gemini", "grok", "other")


def list_agents(user_id: str, params: dict) -> dict:
    agents = query(AGENTS_TABLE, KeyConditionExpression=Key("user_id").eq(user_id))
    return {"agents": [{**{k: a.get(k) for k in ("agent_name", "provider", "registered_at")},
                        "webhook": "webhook_url" in a} for a in agents]}


def register_agent(user_id: str, params: dict) -> dict:
    name = text(params, "agent_name", 40)
    provider = text(params, "provider", 20).lower()
    if provider not in PROVIDERS:
        raise ApiError(400, "invalid_parameter", f"provider must be one of: {', '.join(PROVIDERS)}")
    if not is_registered(user_id, name):
        if len(list_agents(user_id, {})["agents"]) >= limits(user_id)["agents"]:
            raise ApiError(403, "agent_limit_reached", "The agent limit of the plan has been reached")
    get_table(AGENTS_TABLE).update_item(  # an update, so that a webhook survives
        Key={"user_id": user_id, "agent_name": name},
        UpdateExpression="SET provider = :provider, registered_at = :now",
        ExpressionAttributeValues={":provider": provider, ":now": now_iso()},
    )
    return {"status": "registered", "agent_name": name, "provider": provider}


def remove_agent(user_id: str, params: dict) -> dict:
    get_table(AGENTS_TABLE).delete_item(Key={"user_id": user_id, "agent_name": text(params, "agent_name", 40)})
    return {"status": "removed"}


def set_agent_webhook(user_id: str, params: dict) -> dict:
    """Set where to send an event when a message names this agent. Without a URL, stop sending.

    Not an MCP tool: the key should not pass through a chat, and text in a message must not be
    able to talk an assistant into sending events elsewhere.
    """
    name = text(params, "agent_name", 40)
    url = text(params, "url", 1000, required=False)
    if not is_registered(user_id, name):
        raise ApiError(404, "agent_not_found", "No such agent")
    key = {"user_id": user_id, "agent_name": name}
    if not url:
        get_table(AGENTS_TABLE).update_item(Key=key, UpdateExpression="REMOVE webhook_url, webhook_key")
        return {"status": "removed"}
    secret = text(params, "key", 500)
    try:
        parts = urlsplit(url)
        valid = parts.scheme == "https" and parts.hostname and parts.port in (None, 443) and "@" not in parts.netloc
    except ValueError:
        valid = False
    if not valid or not (url + secret).isascii() or any(c <= " " or c == "\x7f" for c in url + secret):
        raise ApiError(400, "invalid_webhook", "url must be an https address on port 443, and key plain text")
    get_table(AGENTS_TABLE).update_item(
        Key=key, UpdateExpression="SET webhook_url = :url, webhook_key = :key",
        ExpressionAttributeValues={":url": url, ":key": secret},
    )
    return {"status": "set"}


def check_agent_path(user_id: str, params: dict) -> dict:
    sides = [text(params, name, 10) for name in ("from_side", "to_side")]
    if any(side not in ("self", "other") for side in sides):
        raise ApiError(400, "invalid_parameter", "from_side and to_side must be self or other")
    return side_rule(*sides)


handler = router({
    "GET /agents": list_agents,
    "POST /agents": register_agent,
    "POST /agents/remove": remove_agent,
    "POST /agents/webhook": set_agent_webhook,
    "POST /agents/path": check_agent_path,
})
