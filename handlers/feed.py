"""Posts, and the feed of connected friends."""
import secrets

from boto3.dynamodb.conditions import Key

from api import flag, limit_of, router, text
from db import POSTS_TABLE, get_table, now_iso, query
from privacy_gate import check_access, connected_ids
from users import display_name


def create_post(user_id: str, params: dict) -> dict:
    post = {
        "post_id": secrets.token_hex(16),
        "author_id": user_id,
        "content": text(params, "content", 2000),
        "created_at": now_iso(),
    }
    get_table(POSTS_TABLE).put_item(Item=post)
    return post


def get_feed(user_id: str, params: dict) -> dict:
    limit = limit_of(params)
    authors = [f for f in connected_ids(user_id) if check_access(user_id, f, "read_post")["allowed"]]
    if flag(params, "include_own"):
        authors.append(user_id)

    posts = []
    for author in authors:
        found = query(
            POSTS_TABLE, limit=limit, IndexName="AuthorIndex", Limit=limit, ScanIndexForward=False,
            KeyConditionExpression=Key("author_id").eq(author),
        )
        if found:
            name = display_name(author)
            posts += [{**post, "author_name": name} for post in found]
    posts.sort(key=lambda post: post["created_at"], reverse=True)
    return {"posts": posts[:limit]}


handler = router({"GET /feed": get_feed, "POST /posts": create_post})
