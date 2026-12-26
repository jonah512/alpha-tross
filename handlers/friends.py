"""Friend requests, the friend list and blocking."""
import privacy_gate as gate
from agent_family import agent_names
from api import ApiError, flag, router, text
from db import each
from plans import limits
from users import display_name, get_user


def _other(user_id: str, params: dict) -> str:
    other = text(params, "target_user_id", 128)
    if other == user_id:
        raise ApiError(400, "cannot_target_self", "That is your own account")
    return other


def _check_room(user_id: str, code: str) -> None:
    if len(gate.connected_ids(user_id)) >= limits(user_id)["friends"]:
        raise ApiError(403, code, "The friend limit of the plan has been reached")


def list_friends(user_id: str, params: dict) -> dict:
    def entry_of(row: dict) -> tuple[str, dict]:
        other, status = row["to_user"], row["status"]
        entry = {"user_id": other, "since": row["updated_at"]}
        if status == "pending":
            incoming = row["requested_by"] == other
            # Someone who sends a request shows their name; the person asked does not, yet.
            if incoming:
                entry["display_name"] = display_name(other)
            return "incoming" if incoming else "outgoing", entry
        entry["display_name"] = display_name(other)
        if status == "connected":
            entry["agents"] = agent_names(other)  # so that a message can name one of them
        return status, entry

    out = {"connected": [], "incoming": [], "outgoing": [], "blocked": []}
    for group, entry in each(entry_of, gate.relationships(user_id)):
        out[group].append(entry)
    return out


def request_friend(user_id: str, params: dict) -> dict:
    other = _other(user_id, params)
    if not get_user(other):
        raise ApiError(404, "user_not_found", "No such user")
    row = gate.get_row(user_id, other)
    if row and row["status"] == "connected":
        return {"status": "connected"}
    if row and row["status"] == "pending":
        if row["requested_by"] == user_id:
            return {"status": "pending"}
        return respond_friend_request(user_id, {"target_user_id": other, "accept": True})
    if row:
        raise ApiError(409, "unblock_first", "You blocked this person; unblock them first")
    _check_room(user_id, "friend_limit_reached")
    if not gate.request(user_id, other):
        raise ApiError(403, "request_not_allowed", "A request cannot be sent to this person")
    return {"status": "pending"}


def respond_friend_request(user_id: str, params: dict) -> dict:
    other = _other(user_id, params)
    row = gate.get_row(user_id, other)
    if not row or row["status"] != "pending" or row["requested_by"] != other:
        raise ApiError(404, "request_not_found", "There is no request from this person")
    if not flag(params, "accept", None):
        gate.remove(user_id, other)
        return {"status": "declined"}
    _check_room(user_id, "friend_limit_reached")
    _check_room(other, "other_friend_limit_reached")
    if not gate.accept(user_id, other):
        raise ApiError(404, "request_not_found", "There is no request from this person")
    return {"status": "connected"}


def remove_friend(user_id: str, params: dict) -> dict:
    gate.remove(user_id, _other(user_id, params))
    return {"status": "removed"}


def block_user(user_id: str, params: dict) -> dict:
    other = _other(user_id, params)
    if not get_user(other):
        raise ApiError(404, "user_not_found", "No such user")
    gate.block(user_id, other)
    return {"status": "blocked"}


def unblock_user(user_id: str, params: dict) -> dict:
    gate.unblock(user_id, _other(user_id, params))
    return {"status": "not_connected"}


handler = router({
    "GET /friends": list_friends,
    "POST /friends/request": request_friend,
    "POST /friends/respond": respond_friend_request,
    "POST /friends/remove": remove_friend,
    "POST /friends/block": block_user,
    "POST /friends/unblock": unblock_user,
})
