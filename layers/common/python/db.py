"""DynamoDB access helpers shared by every handler."""
import os
from datetime import datetime, timezone
from functools import lru_cache

import boto3

USERS_TABLE = os.environ.get("USERS_TABLE", "alpha-tross-users")
RELATIONSHIPS_TABLE = os.environ.get("RELATIONSHIPS_TABLE", "alpha-tross-relationships")
POSTS_TABLE = os.environ.get("POSTS_TABLE", "alpha-tross-posts")
AGENTS_TABLE = os.environ.get("AGENTS_TABLE", "alpha-tross-agents")
INVITES_TABLE = os.environ.get("INVITES_TABLE", "alpha-tross-invites")
QUOTA_TABLE = os.environ.get("QUOTA_TABLE", "alpha-tross-quota")
FILE_UPLOADS_TABLE = os.environ.get("FILE_UPLOADS_TABLE", "alpha-tross-file-uploads")
MESSAGES_TABLE = os.environ.get("MESSAGES_TABLE", "alpha-tross-messages")


@lru_cache(maxsize=1)
def resource():
    return boto3.resource("dynamodb")


def get_table(name: str):
    return resource().Table(name)


def now_iso() -> str:
    """UTC timestamp with a fixed width, so that string order is time order."""
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def query(table: str, limit: int | None = None, **kwargs) -> list[dict]:
    """Query across pages. `limit` counts items left after any FilterExpression."""
    items: list[dict] = []
    while True:
        page = get_table(table).query(**kwargs)
        items.extend(page["Items"])
        if limit is not None and len(items) >= limit:
            return items[:limit]
        if "LastEvaluatedKey" not in page:
            return items
        kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]


def transact(items: list[dict]) -> int | None:
    """Write all items or none. Returns the index of the first failed condition, or None."""
    client = resource().meta.client
    try:
        client.transact_write_items(TransactItems=items)
        return None
    except client.exceptions.TransactionCanceledException as exc:
        for index, reason in enumerate(exc.response.get("CancellationReasons", [])):
            if reason.get("Code") == "ConditionalCheckFailed":
                return index
        raise
