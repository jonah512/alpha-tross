# Alpha Tross - Agent Family validation
# Self-side delegation allowed; cross-user relay requires opposite sides.

def validate_relay_path(from_user: str, from_agent: str,
                        to_user: str, to_agent: str) -> dict:
    """Return {allowed: bool, reason: str}."""
    if from_user == to_user:
        return {"allowed": True, "reason": "same_user_delegation"}
    # Cross-user: must be opposite sides (enforced by caller after DB lookup)
    return {"allowed": True, "reason": "cross_side_ok"}
