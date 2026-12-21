# Alpha Tross - Feed Handler
# Retrieve latest posts from connected friends only.

import json
from privacy_gate import check_access
from db import get_db


def handle_feed(event, context):
    """Return latest posts from the user's connected friends.
    Non-connected authors' posts are automatically filtered out."""
    user_id = event["user_id"]
    limit = min(event.get("limit", 20), 50)

    db = get_db()

    # Get connected friends
    friendships = db.friendships.find({"from_user": user_id, "status": "connected"})
    friend_ids = [f["to_user"] for f in friendships]

    if not friend_ids:
        return {"statusCode": 200, "body": json.dumps({"posts": []})}

    posts = list(
        db.posts.find({"author_id": {"$in": friend_ids}})
        .sort("created_at", -1)
        .limit(limit)
    )

    # Double-check privacy gate on each post author (defense in depth)
    safe_posts = []
    for post in posts:
        gate = check_access(user_id, post["author_id"], "read_post")
        if gate["allowed"]:
            safe_posts.append(
                {
                    "author_id": str(post["author_id"]),
                    "content": post["content"],
                    "created_at": post["created_at"].isoformat(),
                    "has_attachment": bool(post.get("s3_key")),
                }
            )

    return {"statusCode": 200, "body": json.dumps({"posts": safe_posts})}
