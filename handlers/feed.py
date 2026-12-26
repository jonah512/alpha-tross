"""Posts, the feed of connected friends, likes and comments.

Likes and comments share one table, keyed by post: `like#<user>` and `comment#<time>-<random>`.
The post keeps their counts, so that the feed does not have to read them.
"""
import secrets

from boto3.dynamodb.conditions import Key

from api import ApiError, flag, limit_of, router, text
from db import POST_ITEMS_TABLE, POSTS_TABLE, each, get_item, get_table, now_iso, query, resource, transact
from privacy_gate import check_access, connected_ids, is_blocked
from users import display_name

POST_NOT_FOUND = ApiError(404, "post_not_found", "Post not found")
COMMENT_NOT_FOUND = ApiError(404, "comment_not_found", "Comment not found")


def _view(user_id: str, post: dict, author_name: str | None) -> dict:
    likes = max(0, int(post.get("like_count", 0)))
    out = {k: post[k] for k in ("post_id", "author_id", "content", "created_at", "edited_at") if k in post}
    return {
        **out, "author_name": author_name, "mine": post["author_id"] == user_id,
        "like_count": likes, "comment_count": max(0, int(post.get("comment_count", 0))),
        "liked": likes > 0 and get_item(
            POST_ITEMS_TABLE, {"post_id": post["post_id"], "item_id": f"like#{user_id}"}, ConsistentRead=True) is not None,
    }


def _visible_post(user_id: str, params: dict) -> dict:
    """The post, if this user may read it. Otherwise the same answer as for no post at all."""
    post = get_item(POSTS_TABLE, {"post_id": text(params, "post_id", 64)}, ConsistentRead=True)
    if not post or not check_access(user_id, post["author_id"], "read_post")["allowed"]:
        raise POST_NOT_FOUND
    return post


def _own_post(user_id: str, params: dict) -> dict:
    post = _visible_post(user_id, params)
    if post["author_id"] != user_id:
        raise ApiError(403, "not_your_post", "Only the author can change a post")
    return post


def create_post(user_id: str, params: dict) -> dict:
    post = {
        "post_id": secrets.token_hex(16),
        "author_id": user_id,
        "content": text(params, "content", 2000),
        "created_at": now_iso(),
    }
    get_table(POSTS_TABLE).put_item(Item=post)
    return _view(user_id, post, display_name(user_id))


def update_post(user_id: str, params: dict) -> dict:
    content = text(params, "content", 2000)
    post = _own_post(user_id, params)
    table = get_table(POSTS_TABLE)
    try:
        changed = table.update_item(
            Key={"post_id": post["post_id"]},
            UpdateExpression="SET content = :content, edited_at = :now",
            ConditionExpression="attribute_exists(post_id)",  # an update must not bring back a deleted post
            ExpressionAttributeValues={":content": content, ":now": now_iso()},
            ReturnValues="ALL_NEW",
        )["Attributes"]
    except table.meta.client.exceptions.ConditionalCheckFailedException:
        raise POST_NOT_FOUND from None
    return _view(user_id, changed, display_name(user_id))


def delete_post(user_id: str, params: dict) -> dict:
    post_id = _own_post(user_id, params)["post_id"]
    get_table(POSTS_TABLE).delete_item(Key={"post_id": post_id})
    items = query(POST_ITEMS_TABLE, KeyConditionExpression=Key("post_id").eq(post_id),
                  ProjectionExpression="post_id, item_id", ConsistentRead=True)
    each(lambda key: resource().meta.client.delete_item(TableName=POST_ITEMS_TABLE, Key=key), items)
    return {"status": "deleted"}


def _count(post_id: str, counter: str, change: int) -> dict:
    return {"Update": {
        "TableName": POSTS_TABLE, "Key": {"post_id": post_id},
        "UpdateExpression": f"ADD {counter} :change", "ConditionExpression": "attribute_exists(post_id)",
        "ExpressionAttributeValues": {":change": change},
    }}


def like_post(user_id: str, params: dict) -> dict:
    """Like, or take the like back. Asking for what is already so changes nothing."""
    liked = flag(params, "liked", None)
    post_id = _visible_post(user_id, params)["post_id"]
    key = {"post_id": post_id, "item_id": f"like#{user_id}"}
    if liked:
        write = {"Put": {"TableName": POST_ITEMS_TABLE, "Item": {**key, "user_id": user_id, "created_at": now_iso()},
                         "ConditionExpression": "attribute_not_exists(post_id)"}}
    else:
        write = {"Delete": {"TableName": POST_ITEMS_TABLE, "Key": key, "ConditionExpression": "attribute_exists(post_id)"}}
    if transact([write, _count(post_id, "like_count", 1 if liked else -1)]) == 1:
        raise POST_NOT_FOUND
    return {"liked": liked}


def get_comments(user_id: str, params: dict) -> dict:
    """The newest comments, oldest first. `next` is there when earlier ones exist: pass it as `before`."""
    post, limit = _visible_post(user_id, params), limit_of(params)
    before = text(params, "before", 64, required=False)
    key = Key("item_id").between("comment#", before) if before else Key("item_id").begins_with("comment#")
    # `between` includes its end, so one more is read and dropped.
    found = [c for c in query(
        POST_ITEMS_TABLE, limit=limit + 2, Limit=limit + 2, ScanIndexForward=False, ConsistentRead=True,
        KeyConditionExpression=Key("post_id").eq(post["post_id"]) & key,
    ) if c["item_id"] != before]
    page = found[:limit]

    def writer(other: str) -> tuple[bool, str | None]:
        return is_blocked(user_id, other), display_name(other)

    writers = list({c["user_id"] for c in page})
    known = dict(zip(writers, each(writer, writers)))
    comments = [{
        "comment_id": c["item_id"], "content": c["content"], "created_at": c["created_at"],
        "author_name": known[c["user_id"]][1], "mine": c["user_id"] == user_id,
        "can_delete": user_id in (c["user_id"], post["author_id"]),
    } for c in reversed(page) if not known[c["user_id"]][0]]
    out = {"comments": comments}
    return {**out, "next": page[-1]["item_id"]} if len(found) > limit else out


def add_comment(user_id: str, params: dict) -> dict:
    content = text(params, "content", 1000)
    post_id = _visible_post(user_id, params)["post_id"]
    created_at = now_iso()
    comment_id = f"comment#{created_at}-{secrets.token_hex(4)}"
    if transact([
        {"Put": {"TableName": POST_ITEMS_TABLE, "Item": {
            "post_id": post_id, "item_id": comment_id, "user_id": user_id, "content": content, "created_at": created_at}}},
        _count(post_id, "comment_count", 1),
    ]) is not None:
        raise POST_NOT_FOUND
    return {"comment_id": comment_id}


def delete_comment(user_id: str, params: dict) -> dict:
    """For the writer of the comment, and the author of the post."""
    comment_id = text(params, "comment_id", 64)
    post = _visible_post(user_id, params)
    key = {"post_id": post["post_id"], "item_id": comment_id}
    comment = get_item(POST_ITEMS_TABLE, key, ConsistentRead=True) if comment_id.startswith("comment#") else None
    if not comment:
        raise COMMENT_NOT_FOUND
    if user_id not in (comment["user_id"], post["author_id"]):
        raise ApiError(403, "not_your_comment", "Only its writer or the author of the post can delete a comment")
    if transact([
        {"Delete": {"TableName": POST_ITEMS_TABLE, "Key": key, "ConditionExpression": "attribute_exists(post_id)"}},
        _count(post["post_id"], "comment_count", -1),
    ]) is not None:
        raise COMMENT_NOT_FOUND
    return {"status": "deleted"}


def get_feed(user_id: str, params: dict) -> dict:
    limit = limit_of(params)
    authors = connected_ids(user_id)
    if flag(params, "include_own"):
        authors.append(user_id)

    def posts_of(author: str) -> list[tuple[dict, str | None]]:
        if not check_access(user_id, author, "read_post")["allowed"]:
            return []
        found = query(
            POSTS_TABLE, limit=limit, IndexName="AuthorIndex", Limit=limit, ScanIndexForward=False,
            KeyConditionExpression=Key("author_id").eq(author),
        )
        name = display_name(author) if found else None
        return [(post, name) for post in found]

    posts = [post for found in each(posts_of, authors) for post in found]
    posts.sort(key=lambda item: item[0]["created_at"], reverse=True)
    return {"posts": each(lambda item: _view(user_id, *item), posts[:limit])}


handler = router({
    "GET /feed": get_feed,
    "POST /posts": create_post,
    "PUT /posts/{post_id}": update_post,
    "POST /posts/{post_id}/delete": delete_post,
    "POST /posts/{post_id}/like": like_post,
    "GET /posts/{post_id}/comments": get_comments,
    "POST /posts/{post_id}/comments": add_comment,
    "POST /posts/{post_id}/comments/delete": delete_comment,
})
