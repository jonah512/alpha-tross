"""Relationships and the privacy gate.

Each pair has up to two rows, one per direction. Row (A, B) is A's side.
  pending   - both rows exist with the same `requested_by`; no access
  connected - both rows are connected; full access
  blocked   - only the blocker's row exists; hard deny in both directions. The blocked
              person simply sees "not_connected".
"""
from boto3.dynamodb.conditions import Attr, Key

from db import RELATIONSHIPS_TABLE, get_item, get_table, now_iso, query, transact


def get_row(from_user: str, to_user: str) -> dict | None:
    return get_item(RELATIONSHIPS_TABLE, {"from_user": from_user, "to_user": to_user}, ConsistentRead=True)


def status_for(user_id: str, other: str) -> str:
    """The relationship as `user_id` is allowed to see it."""
    return (get_row(user_id, other) or {}).get("status", "not_connected")


def check_access(from_user: str, to_user: str, operation: str) -> dict:
    """Return {allowed: bool, reason: str}. Both sides must be connected."""
    if from_user == to_user:
        return {"allowed": True, "reason": "self"}
    rows = (get_row(from_user, to_user), get_row(to_user, from_user))
    if all(row and row["status"] == "connected" for row in rows):
        return {"allowed": True, "reason": "connected"}
    # One reason for every refusal, so that a block is not revealed.
    return {"allowed": False, "reason": "relationship_not_connected"}


def is_blocked(user_id: str, other: str) -> bool:
    """Whether either of the two blocked the other."""
    return any((row or {}).get("status") == "blocked" for row in (get_row(user_id, other), get_row(other, user_id)))


def relationships(user_id: str) -> list[dict]:
    return query(RELATIONSHIPS_TABLE, KeyConditionExpression=Key("from_user").eq(user_id))


def connected_ids(user_id: str) -> list[str]:
    rows = query(
        RELATIONSHIPS_TABLE,
        KeyConditionExpression=Key("from_user").eq(user_id),
        FilterExpression=Attr("status").eq("connected"),
    )
    return [row["to_user"] for row in rows]


def _put(from_user: str, to_user: str, condition: str, values: dict | None = None, **fields) -> dict:
    put = {
        "TableName": RELATIONSHIPS_TABLE,
        "Item": {"from_user": from_user, "to_user": to_user, "updated_at": now_iso(), **fields},
        "ConditionExpression": condition,
    }
    if values:
        put["ExpressionAttributeNames"] = {"#s": "status"}
        put["ExpressionAttributeValues"] = values
    return {"Put": put}


def request(user_id: str, other: str) -> bool:
    """Create a pending request. False when any relationship, or a block, already exists."""
    new = "attribute_not_exists(from_user)"
    return transact([
        _put(user_id, other, new, status="pending", requested_by=user_id),
        _put(other, user_id, new, status="pending", requested_by=user_id),
    ]) is None


def accept(user_id: str, requester: str) -> bool:
    """Accept a request that `requester` made. False when there is no such request."""
    pending = "#s = :pending AND requested_by = :by"
    values = {":pending": "pending", ":by": requester}
    return transact([
        _put(user_id, requester, pending, values, status="connected", via="request"),
        _put(requester, user_id, pending, values, status="connected", via="request"),
    ]) is None


def connect_by_invite(user_id: str, inviter: str, consume_invite: dict) -> int | None:
    """Use up the invite and connect both sides together. A block on either side wins."""
    open_ = "attribute_not_exists(from_user) OR #s <> :blocked"
    values = {":blocked": "blocked"}
    return transact([
        consume_invite,
        _put(user_id, inviter, open_, values, status="connected", via="invite"),
        _put(inviter, user_id, open_, values, status="connected", via="invite"),
    ])


def _remove_unless_blocked(from_user: str, to_user: str) -> None:
    table = get_table(RELATIONSHIPS_TABLE)
    try:
        table.delete_item(
            Key={"from_user": from_user, "to_user": to_user},
            ConditionExpression="attribute_not_exists(from_user) OR #s <> :blocked",
            ExpressionAttributeNames={"#s": "status"},
            ExpressionAttributeValues={":blocked": "blocked"},
        )
    except table.meta.client.exceptions.ConditionalCheckFailedException:
        pass  # The other person's own block stays in place.


def remove(user_id: str, other: str) -> None:
    """Decline, cancel or unfriend."""
    _remove_unless_blocked(user_id, other)
    _remove_unless_blocked(other, user_id)


def block(user_id: str, other: str) -> None:
    get_table(RELATIONSHIPS_TABLE).put_item(Item={
        "from_user": user_id, "to_user": other, "status": "blocked", "updated_at": now_iso(),
    })
    _remove_unless_blocked(other, user_id)


def unblock(user_id: str, other: str) -> None:
    if status_for(user_id, other) == "blocked":
        get_table(RELATIONSHIPS_TABLE).delete_item(Key={"from_user": user_id, "to_user": other})
