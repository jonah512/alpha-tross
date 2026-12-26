"""Wake an agent when a message names it: one HTTPS POST to the webhook its owner set.

Fed by the messages table's stream, so a slow or broken webhook never delays or loses a message.
The event says only which message arrived. The agent reads the message itself through MCP.
"""
import http.client
import ipaddress
import json
import logging
import socket
import ssl
from datetime import datetime, timezone
from urllib.parse import urlsplit

from boto3.dynamodb.types import TypeDeserializer

from db import AGENTS_TABLE, QUOTA_TABLE, get_table

log = logging.getLogger()
log.setLevel(logging.INFO)

TIMEOUT = 8
# Two agents that answer each other would never stop. Replies are counted along the chain, and
# the hourly cap catches agents that write new messages instead of replies.
MAX_HOPS = 6
MAX_PER_HOUR = 30


class RetryLater(Exception):
    """The webhook may work on another try. Raising it makes the stream send the record again."""


def _just_delivered(record: dict) -> dict | None:
    """The message, if this change is its delivery. Marking as read is a change too, but not that."""
    change = record["dynamodb"]
    new = {k: TypeDeserializer().deserialize(v) for k, v in change.get("NewImage", {}).items()}
    if new.get("status") != "delivered":
        return None
    if record["eventName"] == "INSERT":
        return new
    was = change.get("OldImage", {}).get("status", {}).get("S")
    return new if record["eventName"] == "MODIFY" and was == "awaiting_consent" else None


def _within_hourly_cap(user_id: str, agent: str) -> bool:
    table = get_table(QUOTA_TABLE)
    hour = f"{datetime.now(timezone.utc):%Y-%m-%dT%H}"
    names = {"#h": "hour", "#n": "sent"}
    for update, condition, values in (
        ("SET #n = #n + :one", "#h = :hour AND #n < :max", {":one": 1, ":max": MAX_PER_HOUR}),
        ("SET #h = :hour, #n = :one", "attribute_not_exists(#h) OR #h <> :hour", {":one": 1}),
    ):
        try:
            table.update_item(
                Key={"request_id": f"webhook#{user_id}#{agent}"},
                UpdateExpression=update, ConditionExpression=condition,
                ExpressionAttributeNames=names, ExpressionAttributeValues={":hour": hour, **values},
            )
            return True
        except table.meta.client.exceptions.ConditionalCheckFailedException:
            continue
    return False


def _public_address(host: str) -> str:
    """An address of the host. Refuses hosts that lead into a private network."""
    addresses = [info[4][0] for info in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)]
    for address in addresses:
        ip = ipaddress.ip_address(address)
        if not ip.is_global or ip.is_multicast:
            raise ValueError("webhook host is not public")
    # Lambda has no IPv6 route by default.
    return next((a for a in addresses if ":" not in a), addresses[0])


class _PinnedConnection(http.client.HTTPSConnection):
    """Connects to the address that was checked, so that DNS cannot change in between."""

    def __init__(self, host: str, address: str):
        super().__init__(host, 443, timeout=TIMEOUT)
        self._address = address

    def connect(self):
        raw = socket.create_connection((self._address, 443), TIMEOUT)
        self.sock = ssl.create_default_context().wrap_socket(raw, server_hostname=self.host)


def _post(url: str, key: str, body: dict) -> int:
    """Send the event and return the HTTP status. Redirects are not followed."""
    parts = urlsplit(url)
    connection = _PinnedConnection(parts.hostname, _public_address(parts.hostname))
    try:
        path = (parts.path or "/") + (f"?{parts.query}" if parts.query else "")
        connection.request("POST", path, json.dumps(body), {
            "Content-Type": "application/json", "Authorization": f"Bearer {key}", "User-Agent": "alpha-tross",
        })
        return connection.getresponse().status
    finally:
        connection.close()


def _notify(message: dict) -> None:
    user_id, name, message_id = message["to_user"], message.get("to_agent"), message["message_id"]
    if not name:
        return
    if message["from_user"] == user_id and message.get("from_agent") == name:
        return  # an agent writing to itself
    agent = get_table(AGENTS_TABLE).get_item(Key={"user_id": user_id, "agent_name": name}).get("Item") or {}
    if not agent.get("webhook_url"):
        return
    if message.get("hops", 0) >= MAX_HOPS:
        log.warning("No event for %s: reply chain too long", message_id)
        return
    if not _within_hourly_cap(user_id, name):
        log.warning("No event for %s: hourly cap reached", message_id)
        return
    try:
        status = _post(agent["webhook_url"], agent["webhook_key"],
                       {"event": "message.delivered", "message_id": message_id, "to_agent": name})
    except ValueError as exc:
        log.warning("No event for %s: %s", message_id, exc)
        return
    except (OSError, http.client.HTTPException) as exc:
        raise RetryLater(f"{message_id}: {type(exc).__name__}") from None
    if status == 429 or status >= 500:
        raise RetryLater(f"{message_id}: HTTP {status}")
    log.info("Event for %s: HTTP %s", message_id, status)


def handler(event, context):
    for record in event["Records"]:
        message = _just_delivered(record)
        if message:
            _notify(message)
