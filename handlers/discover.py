# Alpha Tross - Address Book Discovery Handler
# Matches phone/email hashes against registered users, returns connection status only.

import json
from privacy_gate import check_access
from db import get_db
import hashlib


def handle_discover(event, context):
    """Discover which contacts from the user's address book are already on Alpha Tross.
    Returns existence + connection status only. No names, profiles, or details for non-connected users."""
    user_id = event["user_id"]
    contacts = event["contacts"]  # list of {phone, email}

    db = get_db()
    results = []

    for contact in contacts:
        phone_hash = hashlib.sha256(contact.get("phone", "").encode()).hexdigest() if contact.get("phone") else None
        email_hash = hashlib.sha256(contact.get("email", "").encode()).hexdigest() if contact.get("email") else None

        query = {"$or": []}
        if phone_hash:
            query["$or"].append({"phone_hash": phone_hash})
        if email_hash:
            query["$or"].append({"email_hash": email_hash})

        if not query["$or"]:
            continue

        match = db.users.find_one(query, {"_id": 1, "handle": 1})
        if match:
            # Check relationship state
            rel = db.friendships.find_one(
                {"$or": [
                    {"from_user": user_id, "to_user": match["_id"]},
                    {"from_user": match["_id"], "to_user": user_id}
                ]}
            )
            status = rel["status"] if rel else "not_connected"
            results.append({
                "user_id": str(match["_id"]),
                "handle": match.get("handle"),
                "status": status,
                # Deliberately omitting name/profile for non-connected users
            })
        else:
            results.append({"status": "not_registered"})

    return {"statusCode": 200, "body": json.dumps({"contacts": results})}
