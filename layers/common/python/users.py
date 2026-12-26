"""User records. Email and phone are kept only as SHA-256 hashes, never in the clear."""
import hashlib
import re

from db import USERS_TABLE, get_table, now_iso


def _sha256(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def email_hash(email: str) -> str:
    return _sha256(email.strip().lower())


def phone_hash(phone: str) -> str:
    """Expects international format; spaces, dashes and brackets are ignored."""
    return _sha256("+" + re.sub(r"\D", "", phone))


def _verified(claims: dict, name: str) -> bool:
    return str(claims.get(name, "")).lower() == "true"


def ensure_user(claims: dict) -> None:
    """Create the user on first sight, and fill in contact hashes once they are verified.

    Unverified contacts are ignored: otherwise anyone could be discovered as someone else.
    """
    found = {}
    if claims.get("email") and _verified(claims, "email_verified"):
        found["email_hash"] = email_hash(claims["email"])
    if claims.get("phone_number") and _verified(claims, "phone_number_verified"):
        found["phone_hash"] = phone_hash(claims["phone_number"])

    table = get_table(USERS_TABLE)
    user = table.get_item(Key={"user_id": claims["sub"]}).get("Item")
    if user and all(user.get(k) == v for k, v in found.items()):
        return

    sets = ["created_at = if_not_exists(created_at, :now)", "#plan = if_not_exists(#plan, :free)"]
    values = {":now": now_iso(), ":free": "free"}
    names = {"#plan": "plan"}
    if claims.get("name"):
        sets.append("display_name = if_not_exists(display_name, :name)")
        values[":name"] = claims["name"].strip()[:50]
    for key, value in found.items():
        sets.append(f"{key} = :{key}")
        values[f":{key}"] = value
    table.update_item(
        Key={"user_id": claims["sub"]},
        UpdateExpression="SET " + ", ".join(sets),
        ExpressionAttributeNames=names,
        ExpressionAttributeValues=values,
    )


def get_user(user_id: str) -> dict | None:
    return get_table(USERS_TABLE).get_item(Key={"user_id": user_id}).get("Item")


def display_name(user_id: str) -> str | None:
    return (get_user(user_id) or {}).get("display_name")
