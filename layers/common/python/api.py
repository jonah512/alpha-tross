"""API Gateway plumbing: identity, parameters, responses and routing.

The caller's identity comes only from the Cognito authorizer's claims. A `user_id`
in the body, query or tool arguments is never used to decide who is calling.
"""
import base64
import json
import logging
import os
from decimal import Decimal

from users import ensure_user

log = logging.getLogger()


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def _json_default(value):
    if isinstance(value, Decimal):
        return int(value) if value == value.to_integral_value() else float(value)
    raise TypeError(f"Not JSON serializable: {type(value).__name__}")


def dumps(value) -> str:
    return json.dumps(value, default=_json_default, ensure_ascii=False)


def respond(status: int, body=None) -> dict:
    return {
        "statusCode": status,
        "headers": {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            "Access-Control-Allow-Origin": os.environ.get("WEB_BASE_URL", "http://localhost:3000"),
        },
        "body": "" if body is None else dumps(body),
    }


def current_user(event: dict) -> str:
    claims = ((event.get("requestContext") or {}).get("authorizer") or {}).get("claims") or {}
    if not claims.get("sub"):
        raise ApiError(401, "unauthorized", "Sign in is required")
    ensure_user(claims)
    return claims["sub"]


def json_body(event: dict):
    raw = event.get("body")
    if not raw:
        return {}
    try:
        if event.get("isBase64Encoded"):
            raw = base64.b64decode(raw)
        return json.loads(raw)
    except ValueError:
        raise ApiError(400, "invalid_json", "Request body is not valid JSON") from None


def router(routes: dict):
    """Build a Lambda handler from {"METHOD /resource": fn(user_id, params) -> dict}."""

    def handler(event, context):
        try:
            fn = routes.get(f"{event.get('httpMethod')} {event.get('resource')}")
            if not fn:
                raise ApiError(404, "not_found", "No such endpoint")
            user_id = current_user(event)
            body = json_body(event)
            if not isinstance(body, dict):
                raise ApiError(400, "invalid_json", "Request body must be a JSON object")
            params = {
                **(event.get("queryStringParameters") or {}),
                **body,
                **(event.get("pathParameters") or {}),
            }
            return respond(200, fn(user_id, params))
        except ApiError as exc:
            return respond(exc.status, {"error": exc.code, "message": exc.message})
        except Exception:
            log.exception("Unhandled error")
            return respond(500, {"error": "internal", "message": "Something went wrong"})

    return handler


# --- parameter validation -------------------------------------------------

def text(params: dict, name: str, max_len: int, required: bool = True) -> str | None:
    value = params.get(name)
    if value is None or value == "":
        if required:
            raise ApiError(400, "invalid_parameter", f"{name} is required")
        return None
    if not isinstance(value, str):
        raise ApiError(400, "invalid_parameter", f"{name} must be a string")
    value = value.strip()
    if not value and required:
        raise ApiError(400, "invalid_parameter", f"{name} is required")
    if len(value) > max_len:
        raise ApiError(400, "invalid_parameter", f"{name} must be at most {max_len} characters")
    return value or None


def flag(params: dict, name: str, default: bool | None = False) -> bool:
    value = params.get(name, default)
    if value in ("true", "false"):  # query strings
        return value == "true"
    if not isinstance(value, bool):
        raise ApiError(400, "invalid_parameter", f"{name} must be true or false")
    return value


def limit_of(params: dict, default: int = 20, maximum: int = 50) -> int:
    try:
        value = int(params.get("limit", default))
    except (TypeError, ValueError):
        raise ApiError(400, "invalid_parameter", "limit must be a number") from None
    return max(1, min(value, maximum))
