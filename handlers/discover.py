"""Address book discovery: which contacts are already here, and nothing else about them."""
from boto3.dynamodb.conditions import Key

from api import ApiError, router
from db import USERS_TABLE, query
from privacy_gate import status_for
from users import display_name, email_hash, phone_hash

MAX_CONTACTS = 100


def _find(index: str, attribute: str, value: str) -> str | None:
    items = query(USERS_TABLE, limit=1, IndexName=index, KeyConditionExpression=Key(attribute).eq(value))
    return items[0]["user_id"] if items else None


def discover(user_id: str, params: dict) -> dict:
    contacts = params.get("contacts")
    if not isinstance(contacts, list) or not contacts or len(contacts) > MAX_CONTACTS:
        raise ApiError(400, "invalid_parameter", f"contacts must be a list of 1 to {MAX_CONTACTS} items")

    results = []
    for index, contact in enumerate(contacts):
        if not isinstance(contact, dict):
            raise ApiError(400, "invalid_parameter", "Each contact must be an object with email or phone")
        email, phone = contact.get("email"), contact.get("phone")
        match = None
        if isinstance(email, str) and email.strip():
            match = _find("EmailHashIndex", "email_hash", email_hash(email))
        if not match and isinstance(phone, str) and phone.strip():
            match = _find("PhoneHashIndex", "phone_hash", phone_hash(phone))

        # `index` ties a result to its contact without sending the address back.
        if not match:
            results.append({"index": index, "status": "not_registered"})
            continue
        status = "self" if match == user_id else status_for(user_id, match)
        result = {"index": index, "user_id": match, "status": status}
        if status == "connected":
            result["display_name"] = display_name(match)
        results.append(result)
    return {"contacts": results}


handler = router({"POST /discover": discover})
