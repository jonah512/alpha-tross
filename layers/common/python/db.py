"""DynamoDB access helpers shared by every handler."""
import os
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from functools import lru_cache

import boto3
from botocore.config import Config

USERS_TABLE = os.environ.get("USERS_TABLE", "alpha-tross-users")
RELATIONSHIPS_TABLE = os.environ.get("RELATIONSHIPS_TABLE", "alpha-tross-relationships")
POSTS_TABLE = os.environ.get("POSTS_TABLE", "alpha-tross-posts")
AGENTS_TABLE = os.environ.get("AGENTS_TABLE", "alpha-tross-agents")
POST_ITEMS_TABLE = os.environ.get("POST_ITEMS_TABLE", "alpha-tross-post-items")
INVITES_TABLE = os.environ.get("INVITES_TABLE", "alpha-tross-invites")
QUOTA_TABLE = os.environ.get("QUOTA_TABLE", "alpha-tross-quota")
FILE_UPLOADS_TABLE = os.environ.get("FILE_UPLOADS_TABLE", "alpha-tross-file-uploads")
MESSAGES_TABLE = os.environ.get("MESSAGES_TABLE", "alpha-tross-messages")

THREADS = 16


@lru_cache(maxsize=1)
def resource():
    return boto3.resource("dynamodb", config=Config(max_pool_connections=THREADS))


def get_table(name: str):
    return resource().Table(name)


def get_item(table: str, key: dict, **kwargs) -> dict | None:
    return resource().meta.client.get_item(TableName=table, Key=key, **kwargs).get("Item")


@lru_cache(maxsize=1)
def _pool():
    return ThreadPoolExecutor(max_workers=THREADS)


def each(fn, items) -> list:
    """fn of every item, at the same time and in order. For reads that do not depend on each other.

    Inside fn use get_item and query, not get_table: a boto3 client may be shared between
    threads, a resource may not. Nest at most once, or the pool can run out of threads.
    """
    items = list(items)
    if len(items) < 2:
        return [fn(item) for item in items]
    resource()  # created once, before the threads need it
    return list(_pool().map(fn, items))


def now_iso() -> str:
    """UTC timestamp with a fixed width, so that string order is time order."""
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def query(table: str, limit: int | None = None, **kwargs) -> list[dict]:
    """Query across pages. `limit` counts items left after any FilterExpression."""
    items: list[dict] = []
    while True:
        page = resource().meta.client.query(TableName=table, **kwargs)
        items.extend(page["Items"])
        if limit is not None and len(items) >= limit:
            return items[:limit]
        if "LastEvaluatedKey" not in page:
            return items
        kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]


def transact(items: list[dict], tries: int = 4) -> int | None:
    """Write all items or none. Returns the index of the first failed condition, or None."""
    client = resource().meta.client
    try:
        client.transact_write_items(TransactItems=items)
        return None
    except client.exceptions.TransactionCanceledException as exc:
        codes = [reason.get("Code") for reason in exc.response.get("CancellationReasons", [])]
        if "ConditionalCheckFailed" in codes:
            return codes.index("ConditionalCheckFailed")
        if "TransactionConflict" not in codes or tries <= 1:
            raise
    # Someone else changed the same item at this moment, such as two people liking one post.
    time.sleep(0.05 * (5 - tries))
    return transact(items, tries - 1)
