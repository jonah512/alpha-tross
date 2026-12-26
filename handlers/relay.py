"""Relay messages between people's agents, and read them."""
import os
from functools import lru_cache

import boto3
from boto3.dynamodb.conditions import Attr, Key
from botocore.config import Config

from agent_family import is_registered
from api import ApiError, flag, limit_of, router, text
from db import MESSAGES_TABLE, each, get_table, now_iso, query, transact
from messages import QUOTA_ERROR, deliver
from plans import charge_relay
from users import display_name

DOWNLOAD_EXPIRY = 3600


@lru_cache(maxsize=1)
def _s3():
    return boto3.client("s3", config=Config(signature_version="s3v4"))


def relay(user_id: str, params: dict) -> dict:
    to_user = text(params, "to_user_id", 128)
    to_agent = text(params, "to_agent", 40, required=False)
    reply_to = text(params, "in_reply_to", 64, required=False)
    hops = None
    if reply_to:
        original = get_table(MESSAGES_TABLE).get_item(Key={"to_user": user_id, "message_id": reply_to}).get("Item")
        if not original or original["from_user"] != to_user:
            raise ApiError(404, "message_not_found", "The message being answered was not found")
        hops = int(original.get("hops", 0)) + 1  # notify.py stops waking agents in long chains
        # An answer goes back to the agent that wrote, unless that agent is gone.
        sender = original.get("from_agent")
        if not to_agent and sender and is_registered(to_user, sender):
            to_agent = sender
    return deliver(
        user_id, to_user,
        text(params, "from_agent", 40, required=False),
        to_agent,
        quota_share=flag(params, "quota_share"),
        kind="text", text=text(params, "message", 4000), in_reply_to=reply_to, hops=hops,
    )


def _other(item: dict, box: str) -> str:
    return item["from_user"] if box == "inbox" else item["to_user"]


def _view(item: dict, box: str, names: dict) -> dict:
    fields = ("message_id", "from_user", "to_user", "from_agent", "to_agent", "kind", "status",
              "read", "created_at", "in_reply_to", "text", "filename", "content_type")
    out = {k: item[k] for k in fields if k in item}
    out["other_name"] = names[_other(item, box)]
    if box == "inbox":
        if item["status"] == "awaiting_consent":
            out["text"] = item.get("text", "")[:100]
        elif item["kind"] == "file":
            # Signed on each read: a link signed by Lambda dies with its temporary credentials.
            out["download_url"] = _s3().generate_presigned_url(
                "get_object",
                Params={
                    "Bucket": os.environ["S3_BUCKET"], "Key": item["s3_key"],
                    "ResponseContentDisposition": "attachment",
                },
                ExpiresIn=DOWNLOAD_EXPIRY,
            )
    return out


def get_messages(user_id: str, params: dict) -> dict:
    """One page, newest first. `next` is there when older messages follow: pass it as `before`."""
    box = params.get("box", "inbox")
    if box not in ("inbox", "sent"):
        raise ApiError(400, "invalid_parameter", "box must be inbox or sent")
    limit, unread_only = limit_of(params), flag(params, "unread_only")
    before = text(params, "before", 64, required=False)
    args = {"ScanIndexForward": False}
    if not unread_only:  # unread messages may be far apart, so small reads would take many rounds
        args["Limit"] = limit + 1
    if box == "sent":
        args["IndexName"], keys = "FromUserIndex", Key("from_user").eq(user_id)
    else:
        keys = Key("to_user").eq(user_id)
        keep = Attr("status").ne("declined")
        if unread_only:
            keep &= Attr("read").eq(False)
        args["FilterExpression"] = keep
    # Message IDs start with the time, so that their order is the order of the messages.
    args["KeyConditionExpression"] = keys & Key("message_id").lt(before) if before else keys
    found = query(MESSAGES_TABLE, limit=limit + 1, **args)
    items = found[:limit]
    others = list({_other(m, box) for m in items})
    names = dict(zip(others, each(display_name, others)))
    page = {"messages": [_view(m, box, names) for m in items]}
    return {**page, "next": items[-1]["message_id"]} if len(found) > limit else page


def mark_read(user_id: str, params: dict) -> dict:
    table = get_table(MESSAGES_TABLE)
    try:
        table.update_item(
            Key={"to_user": user_id, "message_id": text(params, "message_id", 64)},
            UpdateExpression="SET #r = :true",
            ConditionExpression="#s = :delivered",
            ExpressionAttributeNames={"#r": "read", "#s": "status"},
            ExpressionAttributeValues={":true": True, ":delivered": "delivered"},
        )
    except table.meta.client.exceptions.ConditionalCheckFailedException:
        raise ApiError(404, "message_not_found", "Message not found") from None
    return {"status": "read"}


def respond_quota_request(user_id: str, params: dict) -> dict:
    """Accept or decline paying for one held message. Accepting uses one of your relays."""
    accept = flag(params, "accept", None)
    writes = [{"Update": {
        "TableName": MESSAGES_TABLE,
        "Key": {"to_user": user_id, "message_id": text(params, "message_id", 64)},
        "UpdateExpression": "SET #s = :new, responded_at = :now",
        "ConditionExpression": "#s = :held",
        "ExpressionAttributeNames": {"#s": "status"},
        "ExpressionAttributeValues": {
            ":new": "delivered" if accept else "declined", ":held": "awaiting_consent", ":now": now_iso(),
        },
    }}]
    if accept:
        writes.append(charge_relay(user_id))
    failed = transact(writes)
    if failed == 0:
        raise ApiError(404, "message_not_found", "No request is waiting for an answer")
    if failed is not None:
        raise QUOTA_ERROR
    return {"status": "delivered" if accept else "declined"}


handler = router({
    "POST /relay": relay,
    "GET /messages": get_messages,
    "POST /messages/read": mark_read,
    "POST /messages/consent": respond_quota_request,
})
