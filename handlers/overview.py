"""What every page of the web app shows, in one request: profile, friends, agents and unread count."""
from boto3.dynamodb.conditions import Attr, Key

import family
import friends
import profile
from api import router
from db import MESSAGES_TABLE, each, query

MAX_UNREAD = 50


def _unread(user_id: str, params: dict) -> int:
    return len(query(
        MESSAGES_TABLE, limit=MAX_UNREAD, KeyConditionExpression=Key("to_user").eq(user_id),
        FilterExpression=Attr("status").ne("declined") & Attr("read").eq(False), ProjectionExpression="message_id",
    ))


def overview(user_id: str, params: dict) -> dict:
    me, people, agents, unread = each(
        lambda part: part(user_id, {}), [profile.get_profile, friends.list_friends, family.list_agents, _unread])
    return {"me": me, "friends": people, **agents, "unread": unread}


handler = router({"GET /overview": overview})
