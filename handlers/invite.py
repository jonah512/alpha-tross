"""One-time invite links. Using one connects both people immediately."""
import os
import secrets
from datetime import datetime, timedelta, timezone

from api import ApiError, router, text
from db import INVITES_TABLE, get_table, now_iso
from plans import limits
from privacy_gate import connect_by_invite, connected_ids, status_for
from users import display_name, email_hash, get_user

INVITE_EXPIRY_HOURS = 72


def create_invite(user_id: str, params: dict) -> dict:
    """`target_hint` is optional; when given, only the owner of that email can use the link."""
    hint = text(params, "target_hint", 254, required=False)
    if hint and "@" not in hint:
        raise ApiError(400, "invalid_parameter", "target_hint must be an email address")

    token = secrets.token_urlsafe(32)
    expires = datetime.now(timezone.utc) + timedelta(hours=INVITE_EXPIRY_HOURS)
    item = {
        "token": token,
        "from_user": user_id,
        "status": "active",
        "created_at": now_iso(),
        "expires_at": expires.isoformat(timespec="microseconds"),
    }
    if hint:
        item["target_hint_hash"] = email_hash(hint)
    get_table(INVITES_TABLE).put_item(Item=item)

    # The token sits in the fragment, which browsers do not send to web servers.
    base = os.environ.get("WEB_BASE_URL", "http://localhost:3000")
    return {"token": token, "link": f"{base}/#invite={token}", "expires_in_hours": INVITE_EXPIRY_HOURS}


def use_invite(user_id: str, params: dict) -> dict:
    token = text(params, "token", 128)
    invite = get_table(INVITES_TABLE).get_item(Key={"token": token}, ConsistentRead=True).get("Item")
    if not invite or invite["status"] != "active":
        raise ApiError(404, "invite_not_found", "Invite not found or already used")
    if invite["expires_at"] < now_iso():
        raise ApiError(410, "invite_expired", "Invite expired")

    inviter = invite["from_user"]
    if inviter == user_id:
        raise ApiError(400, "own_invite", "You cannot use your own invite")
    hint = invite.get("target_hint_hash")
    if hint and hint != (get_user(user_id) or {}).get("email_hash"):
        raise ApiError(403, "invite_for_someone_else", "This invite is for another email address")
    if status_for(user_id, inviter) != "connected":
        for person, code in ((user_id, "friend_limit_reached"), (inviter, "other_friend_limit_reached")):
            if len(connected_ids(person)) >= limits(person)["friends"]:
                raise ApiError(403, code, "The friend limit of the plan has been reached")

    failed = connect_by_invite(user_id, inviter, {"Update": {
        "TableName": INVITES_TABLE,
        "Key": {"token": token},
        "UpdateExpression": "SET #s = :used, used_by = :user, used_at = :now",
        "ConditionExpression": "#s = :active",
        "ExpressionAttributeNames": {"#s": "status"},
        "ExpressionAttributeValues": {
            ":used": "used", ":active": "active", ":user": user_id, ":now": now_iso(),
        },
    }})
    if failed == 0:
        raise ApiError(404, "invite_not_found", "Invite not found or already used")
    if failed is not None:
        raise ApiError(403, "request_not_allowed", "You cannot connect with this person")
    return {"status": "connected", "friend": {"user_id": inviter, "display_name": display_name(inviter)}}


handler = router({"POST /invite": create_invite, "POST /invite/{token}": use_invite})
