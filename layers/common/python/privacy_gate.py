# Alpha Tross - Privacy Gate
# Hard gate: pending = existence only, connected = full access, blocked = deny.

def check_access(from_user: str, to_user: str, operation: str) -> dict:
    """Return {allowed: bool, reason: str}."""
    if from_user == to_user:
        return {"allowed": True, "reason": "self"}

    # In production this reads from Mongo. Stub for layer packaging.
    # Real implementation lives in handlers that import this.
    return {"allowed": False, "reason": "relationship_not_connected"}
