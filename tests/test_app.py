"""End-to-end tests: every request goes through the routes in template.yaml."""
import json
import re
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent / "dev"))
import local_aws  # noqa: E402
from moto import mock_aws  # noqa: E402


@pytest.fixture(autouse=True)
def aws():
    with mock_aws():
        import db
        import file_relay
        import relay
        from handlers import relay as packaged_relay
        for cached in (db.resource, db._pool, file_relay._s3, relay._s3, packaged_relay._s3):
            cached.cache_clear()
        local_aws.create_storage()
        yield


class Person:
    def __init__(self, name, **claims):
        self.id = f"sub-{name}"
        self.claims = {"sub": self.id, "name": name, "email": f"{name}@example.com",
                       "email_verified": "true", **claims}
        assert self.get("/me")["user_id"] == self.id

    def call(self, method, path, body=None, status=200, query=None):
        result = local_aws.invoke(method, path, self.claims, query, None if body is None else json.dumps(body))
        assert result["statusCode"] == status, result["body"]
        return json.loads(result["body"])

    def get(self, path, status=200, **query):
        return self.call("GET", path, None, status, query)

    def post(self, path, status=200, **body):
        return self.call("POST", path, body, status)

    def inbox(self, **query):
        return self.get("/messages", **query)["messages"]

    def rpc(self, method, status=200, **params):
        return self.call("POST", "/mcp", {"jsonrpc": "2.0", "id": 1, "method": method, "params": params}, status)

    def tool(self, name, **arguments):
        result = self.rpc("tools/call", name=name, arguments=arguments)["result"]
        return result["isError"], json.loads(result["content"][0]["text"])


@pytest.fixture
def ann():
    return Person("ann")


@pytest.fixture
def bob():
    return Person("bob")


def connect(a, b):
    b.post("/invite/" + a.post("/invite")["token"])


# --- identity ---

def test_requires_sign_in():
    for method, path in (("GET", "/me"), ("POST", "/relay"), ("POST", "/mcp")):
        assert local_aws.invoke(method, path, None)["statusCode"] == 401


def test_user_id_in_the_request_is_ignored(ann, bob):
    ann.post("/posts", content="hi", user_id=bob.id, author_id=bob.id)
    ann.tool("create_post", content="hi again", user_id=bob.id)
    assert {p["author_id"] for p in ann.get("/feed", include_own="true")["posts"]} == {ann.id}
    assert bob.get("/feed", include_own="true", user_id=ann.id)["posts"] == []
    assert ann.tool("get_profile", user_id=bob.id)[1]["user_id"] == ann.id


def test_contacts_are_stored_only_as_hashes(ann):
    import db
    assert "ann@example.com" not in str(db.get_table(db.USERS_TABLE).scan()["Items"])


def test_unverified_email_is_not_discoverable(bob):
    Person("eve", email="victim@example.com", email_verified="false")
    assert bob.post("/discover", contacts=[{"email": "victim@example.com"}])["contacts"][0]["status"] == "not_registered"


# --- friends ---

def test_discover_then_request_then_accept(ann, bob):
    found = ann.post("/discover", contacts=[{"email": " BOB@example.com"}, {"email": "no@example.com"}])["contacts"]
    assert found == [{"index": 0, "user_id": bob.id, "status": "not_connected"},
                     {"index": 1, "status": "not_registered"}]
    assert ann.post("/friends/request", target_user_id=bob.id)["status"] == "pending"
    assert "display_name" not in ann.get("/friends")["outgoing"][0]
    assert bob.get("/friends")["incoming"][0]["display_name"] == "ann"
    ann.post("/relay", 403, to_user_id=bob.id, message="too early")
    ann.post("/friends/respond", 404, target_user_id=bob.id, accept=True)  # cannot accept your own request
    assert bob.post("/friends/respond", target_user_id=ann.id, accept=True)["status"] == "connected"
    assert ann.get("/friends")["connected"][0]["display_name"] == "bob"


def test_requests_that_cross_connect(ann, bob):
    ann.post("/friends/request", target_user_id=bob.id)
    assert bob.post("/friends/request", target_user_id=ann.id)["status"] == "connected"


def test_decline_and_unfriend(ann, bob):
    ann.post("/friends/request", target_user_id=bob.id)
    assert bob.post("/friends/respond", target_user_id=ann.id, accept=False)["status"] == "declined"
    assert ann.get("/friends")["outgoing"] == []
    connect(ann, bob)
    ann.post("/friends/remove", target_user_id=bob.id)
    bob.post("/relay", 403, to_user_id=ann.id, message="x")


def test_block_denies_and_is_not_revealed(ann, bob):
    connect(ann, bob)
    ann.post("/friends/block", target_user_id=bob.id)
    assert bob.post("/relay", 403, to_user_id=ann.id, message="x")["error"] == "relationship_not_connected"
    assert bob.post("/discover", contacts=[{"email": "ann@example.com"}])["contacts"][0]["status"] == "not_connected"
    bob.post("/friends/request", 403, target_user_id=ann.id)
    bob.post("/friends/remove", target_user_id=ann.id)  # must not lift the block
    bob.post("/friends/unblock", target_user_id=ann.id)
    bob.post("/invite/" + ann.post("/invite")["token"], 403)
    assert ann.get("/friends")["blocked"][0]["user_id"] == bob.id
    ann.post("/friends/unblock", target_user_id=bob.id)
    connect(ann, bob)


def test_invite_rules(ann, bob):
    token = ann.post("/invite")["token"]
    assert ann.post(f"/invite/{token}", 400)["error"] == "own_invite"
    assert bob.post(f"/invite/{token}")["friend"]["display_name"] == "ann"
    Person("cat").post(f"/invite/{token}", 404)

    private = ann.post("/invite", target_hint="Dan@example.com")["token"]
    Person("cat").post(f"/invite/{private}", 403)
    Person("dan").post(f"/invite/{private}")


def test_expired_invite(ann, bob):
    import db
    token = ann.post("/invite")["token"]
    db.get_table(db.INVITES_TABLE).update_item(
        Key={"token": token}, UpdateExpression="SET expires_at = :t",
        ExpressionAttributeValues={":t": "2020-01-01T00:00:00.000000+00:00"})
    bob.post(f"/invite/{token}", 410)


def test_friend_limit(ann):
    for n in range(10):
        connect(ann, Person(f"p{n}"))
    late = Person("late")
    assert late.post("/invite/" + ann.post("/invite")["token"], 403)["error"] == "other_friend_limit_reached"


# --- messages ---

def test_relay_and_reply(ann, bob):
    connect(ann, bob)
    ann.post("/agents", agent_name="Finn", provider="claude")
    sent = ann.post("/relay", to_user_id=bob.id, from_agent="Finn", message="점심 어때?")
    [message] = bob.inbox(unread_only="true")
    assert (message["text"], message["from_agent"], message["other_name"]) == ("점심 어때?", "Finn", "ann")
    bob.post("/relay", to_user_id=ann.id, message="좋아", in_reply_to=sent["message_id"])
    assert ann.inbox()[0]["in_reply_to"] == sent["message_id"]
    assert ann.inbox(box="sent")[0]["other_name"] == "bob"
    bob.post("/messages/read", message_id=sent["message_id"])
    assert bob.inbox(unread_only="true") == []
    ann.post("/messages/read", 404, message_id=sent["message_id"])  # not in ann's inbox


def test_messages_come_in_pages(ann, bob):
    connect(ann, bob)
    for i in range(5):
        ann.post("/relay", to_user_id=bob.id, message=str(i))
    for reader, box in ((bob, "inbox"), (ann, "sent")):
        texts, before, sizes = [], {}, []
        while True:
            page = reader.get("/messages", box=box, limit="2", **before)
            texts += [m["text"] for m in page["messages"]]
            sizes.append(len(page["messages"]))
            if "next" not in page:
                break
            before = {"before": page["next"]}
        assert texts == ["4", "3", "2", "1", "0"] and sizes == [2, 2, 1]
    assert "next" not in bob.get("/messages", limit="5")  # exactly full is not followed by an empty page


def test_declined_messages_leave_no_gap_in_a_page(ann, bob):
    connect(ann, bob)
    ann.post("/relay", to_user_id=bob.id, message="old")
    for _ in range(4):
        held = ann.post("/relay", to_user_id=bob.id, message="x", quota_share=True)["message_id"]
        bob.post("/messages/consent", message_id=held, accept=False)
    ann.post("/relay", to_user_id=bob.id, message="new")
    page = bob.get("/messages", limit="2")
    assert [m["text"] for m in page["messages"]] == ["new", "old"] and "next" not in page


def test_relay_validates_agents_and_reply(ann, bob):
    connect(ann, bob)
    assert ann.post("/relay", 400, to_user_id=bob.id, from_agent="Ghost", message="x")["error"] == "from_agent_not_registered"
    assert ann.post("/relay", 400, to_user_id=bob.id, to_agent="Ghost", message="x")["error"] == "to_agent_not_registered"
    ann.post("/relay", 404, to_user_id=bob.id, in_reply_to="nope", message="x")


def set_usage(user_id, count):
    import db
    import plans
    db.get_table(db.QUOTA_TABLE).put_item(Item={**plans._usage_key(user_id), "relays": count})


def test_monthly_limit_stops_delivery(ann, bob):
    connect(ann, bob)
    set_usage(ann.id, 99)
    ann.post("/relay", to_user_id=bob.id, message="last")
    assert ann.post("/relay", 429, to_user_id=bob.id, message="over")["error"] == "relay_limit_reached"
    assert len(bob.inbox()) == 1
    assert ann.get("/me")["usage"]["relays"] == {"used": 100, "limit": 100}


def test_quota_share_waits_for_consent_and_charges_the_recipient(ann, bob):
    connect(ann, bob)
    first = ann.post("/relay", to_user_id=bob.id, message="a" * 300, quota_share=True)["message_id"]
    assert len(bob.inbox()[0]["text"]) == 100
    bob.post("/messages/read", 404, message_id=first)
    ann.post("/messages/consent", 404, message_id=first, accept=True)  # only the recipient decides
    bob.post("/messages/consent", message_id=first, accept=True)
    bob.post("/messages/consent", 404, message_id=first, accept=True)
    assert len(bob.inbox()[0]["text"]) == 300
    assert (ann.get("/me")["usage"]["relays"]["used"], bob.get("/me")["usage"]["relays"]["used"]) == (0, 1)

    second = ann.post("/relay", to_user_id=bob.id, message="b", quota_share=True)
    assert second["status"] == "awaiting_consent"  # accepting once does not cover the next one
    set_usage(bob.id, 100)
    bob.post("/messages/consent", 429, message_id=second["message_id"], accept=True)
    bob.post("/messages/consent", message_id=second["message_id"], accept=False)
    assert len(bob.inbox()) == 1


def test_message_to_a_friends_agent(ann, bob):
    connect(ann, bob)
    bob.post("/agents", agent_name="Kevin", provider="grok")
    ann.post("/agents", agent_name="Clark", provider="claude")
    assert ann.get("/friends")["connected"][0]["agents"] == ["Kevin"]
    ann.post("/relay", to_user_id=bob.id, from_agent="Clark", to_agent="Kevin", message="hi")
    [message] = bob.get("/messages")["messages"]
    assert message["to_agent"] == "Kevin"

    def answer(**extra):
        bob.post("/relay", to_user_id=ann.id, message="yes", in_reply_to=message["message_id"], **extra)
        return ann.get("/messages")["messages"][0].get("to_agent")

    assert answer() == "Clark"
    ann.post("/agents", agent_name="Finn", provider="claude")
    assert answer(to_agent="Finn") == "Finn"
    ann.post("/agents/remove", agent_name="Clark")
    assert answer() is None


def stream_record(old, new):
    from boto3.dynamodb.types import TypeSerializer
    image = lambda item: {k: TypeSerializer().serialize(v) for k, v in item.items()}  # noqa: E731
    return {"eventName": "MODIFY" if old else "INSERT",
            "dynamodb": {"NewImage": image(new), **({"OldImage": image(old)} if old else {})}}


@pytest.fixture
def events(monkeypatch):
    """Runs notify.py on messages, and records what it would send."""
    import db
    import notify

    class Events(list):
        status = 200

        def feed(self, message_id, to, old=None):
            item = db.get_table(db.MESSAGES_TABLE).get_item(Key={"to_user": to.id, "message_id": message_id})["Item"]
            notify.handler({"Records": [stream_record(old and {**item, **old}, item)]}, None)

    sent = Events()
    monkeypatch.setattr(notify, "_post", lambda url, key, body: sent.append((url, key, body)) or sent.status)
    return sent


HOOK = {"url": "https://hooks.example/k", "key": "s3cret"}


def test_webhook_event_for_a_named_agent(ann, bob, events):
    import notify
    connect(ann, bob)
    bob.post("/agents", agent_name="Kevin", provider="grok")
    send = lambda **extra: ann.post("/relay", to_user_id=bob.id, message="secret text", **extra)["message_id"]  # noqa: E731
    events.feed(send(to_agent="Kevin"), bob)
    assert events == []  # no webhook yet

    bob.post("/agents/webhook", agent_name="Kevin", **HOOK)
    bob.post("/agents", agent_name="Kevin", provider="grok")  # registering again keeps it
    [agent] = bob.get("/agents")["agents"]
    assert agent["webhook"] is True and "s3cret" not in json.dumps(agent)
    events.feed(send(), bob)
    assert events == []  # for the person, not an agent

    message_id = send(to_agent="Kevin")
    events.feed(message_id, bob)
    body = {"event": "message.delivered", "message_id": message_id, "to_agent": "Kevin"}
    assert events == [(HOOK["url"], HOOK["key"], body)]
    events.feed(message_id, bob, old={"read": False})  # marked as read
    assert len(events) == 1

    events.status = 503
    with pytest.raises(notify.RetryLater):
        events.feed(message_id, bob)
    events.status = 401
    events.feed(message_id, bob)  # a retry would not help

    bob.post("/agents/webhook", agent_name="Kevin")
    assert bob.get("/agents")["agents"][0]["webhook"] is False


def test_webhook_waits_for_consent(ann, bob, events):
    connect(ann, bob)
    bob.post("/agents", agent_name="Kevin", provider="grok")
    bob.post("/agents/webhook", agent_name="Kevin", **HOOK)
    held = ann.post("/relay", to_user_id=bob.id, to_agent="Kevin", message="x", quota_share=True)["message_id"]
    events.feed(held, bob)
    assert events == []
    bob.post("/messages/consent", message_id=held, accept=True)
    events.feed(held, bob, old={"status": "awaiting_consent"})
    assert len(events) == 1


def test_webhook_loops_stop(ann, events, monkeypatch):
    import notify
    for name in ("A", "B"):
        ann.post("/agents", agent_name=name, provider="grok")
        ann.post("/agents/webhook", agent_name=name, **HOOK)
    message_id = ann.post("/relay", to_user_id=ann.id, from_agent="A", to_agent="A", message="x")["message_id"]
    events.feed(message_id, ann)
    assert events == []  # an agent does not wake itself

    message_id, writer = None, "A"
    for _ in range(10):
        extra = {"in_reply_to": message_id} if message_id else {"to_agent": "B"}
        message_id = ann.post("/relay", to_user_id=ann.id, from_agent=writer, message="x", **extra)["message_id"]
        events.feed(message_id, ann)
        writer = "B" if writer == "A" else "A"
    assert len(events) == notify.MAX_HOPS

    events.clear()
    monkeypatch.setattr(notify, "MAX_PER_HOUR", 5)
    for _ in range(8):
        message_id = ann.post("/relay", to_user_id=ann.id, from_agent="A", to_agent="B", message="x")["message_id"]
        events.feed(message_id, ann)
    assert len(events) == 5 - notify.MAX_HOPS // 2


@pytest.mark.parametrize("url", ["http://hooks.example/", "https://hooks.example:8443/", "https://u@hooks.example/",
                                 "https:///x", "https://hooks.example/a b", "https://[bad/"])
def test_webhook_address_rules(ann, url):
    ann.post("/agents", agent_name="A", provider="grok")
    assert ann.post("/agents/webhook", 400, agent_name="A", url=url, key="k")["error"] == "invalid_webhook"


def test_webhook_needs_an_agent_and_a_key(ann):
    assert ann.post("/agents/webhook", 404, agent_name="Ghost", **HOOK)["error"] == "agent_not_found"
    ann.post("/agents", agent_name="A", provider="grok")
    ann.post("/agents/webhook", 400, agent_name="A", url=HOOK["url"])


@pytest.mark.parametrize("address, allowed", [
    ("93.184.216.34", True), ("127.0.0.1", False), ("10.0.0.5", False), ("169.254.169.254", False), ("::1", False),
])
def test_webhook_never_reaches_private_networks(monkeypatch, address, allowed):
    import notify
    monkeypatch.setattr(notify.socket, "getaddrinfo", lambda *a, **k: [(0, 0, 0, "", (address, 443))])
    if allowed:
        assert notify._public_address("hooks.example") == address
    else:
        with pytest.raises(ValueError):
            notify._public_address("hooks.example")


def test_agents_stay_hidden_until_connected(ann, bob):
    bob.post("/agents", agent_name="Kevin", provider="grok")
    bob.post("/friends/request", target_user_id=ann.id)
    assert "agents" not in ann.get("/friends")["incoming"][0]


def test_agents(ann):
    ann.post("/agents", agent_name="A", provider="claude")
    ann.post("/agents", agent_name="B", provider="ChatGPT")
    assert ann.post("/agents", 403, agent_name="C", provider="grok")["error"] == "agent_limit_reached"
    ann.post("/agents", agent_name="A", provider="gemini")  # updating is fine at the limit
    ann.post("/relay", to_user_id=ann.id, from_agent="A", to_agent="B", message="delegate")
    assert ann.get("/me")["usage"]["relays"]["used"] == 0
    ann.post("/agents/remove", agent_name="A")
    assert [a["agent_name"] for a in ann.get("/agents")["agents"]] == ["B"]
    assert ann.post("/agents/path", from_side="self", to_side="other")["allowed"] is True
    assert ann.post("/agents/path", from_side="other", to_side="other")["allowed"] is False


def test_feed_shows_only_friends_newest_first(ann, bob):
    Person("stranger").post("/posts", content="secret")
    connect(ann, bob)
    for n in range(3):
        bob.post("/posts", content=str(n))
    ann.post("/posts", content="mine")
    assert [p["content"] for p in ann.get("/feed", limit="2")["posts"]] == ["2", "1"]
    assert ann.get("/feed", include_own="true")["posts"][0]["content"] == "mine"


def test_edit_and_delete_a_post(ann, bob):
    connect(ann, bob)
    post_id = ann.post("/posts", content="helo")["post_id"]
    edited = ann.call("PUT", f"/posts/{post_id}", {"content": "hello"})
    assert edited["content"] == "hello" and edited["edited_at"]
    [seen] = bob.get("/feed")["posts"]
    assert (seen["content"], seen["mine"], seen["author_name"]) == ("hello", False, "ann")
    assert bob.call("PUT", f"/posts/{post_id}", {"content": "x"}, 403)["error"] == "not_your_post"
    bob.post(f"/posts/{post_id}/delete", 403)

    import db
    bob.post(f"/posts/{post_id}/like", liked=True)
    bob.post(f"/posts/{post_id}/comments", content="hi")
    ann.post(f"/posts/{post_id}/delete")
    assert bob.get("/feed")["posts"] == [] and db.get_table(db.POST_ITEMS_TABLE).scan()["Items"] == []
    for path, body in (("like", {"liked": True}), ("comments", {"content": "x"}), ("delete", {})):
        ann.post(f"/posts/{post_id}/{path}", 404, **body)
    ann.call("PUT", f"/posts/{post_id}", {"content": "x"}, 404)


def test_likes_count_once_per_person(ann, bob):
    connect(ann, bob)
    post_id = ann.post("/posts", content="x")["post_id"]
    state = lambda who: [(p["like_count"], p["liked"]) for p in who.get("/feed", include_own="true")["posts"]]  # noqa: E731
    assert state(ann) == [(0, False)]
    for _ in range(2):
        bob.post(f"/posts/{post_id}/like", liked=True)
    assert state(ann) == [(1, False)] and state(bob) == [(1, True)]
    ann.post(f"/posts/{post_id}/like", liked=True)
    for _ in range(2):
        bob.post(f"/posts/{post_id}/like", liked=False)
    assert state(ann) == [(1, True)] and state(bob) == [(1, False)]
    bob.post(f"/posts/{post_id}/like", 400)


def test_comments(ann, bob):
    connect(ann, bob)
    cat = Person("cat")
    connect(ann, cat)
    post_id = ann.post("/posts", content="x")["post_id"]
    path = f"/posts/{post_id}/comments"
    for i in range(5):
        (bob if i % 2 else cat).post(path, content=str(i))
    page = bob.get(path, limit="2")
    assert [(c["content"], c["author_name"], c["mine"]) for c in page["comments"]] == [("3", "bob", True), ("4", "cat", False)]
    texts = [c["content"] for c in page["comments"]]
    while "next" in page:
        page = bob.get(path, limit="2", before=page["next"])
        texts = [c["content"] for c in page["comments"]] + texts
    assert texts == ["0", "1", "2", "3", "4"]

    by_text = {c["content"]: c for c in bob.get(path)["comments"]}
    assert by_text["1"]["can_delete"] and not by_text["0"]["can_delete"]
    assert bob.post(path + "/delete", 403, comment_id=by_text["0"]["comment_id"])["error"] == "not_your_comment"
    bob.post(path + "/delete", comment_id=by_text["1"]["comment_id"])
    ann.post(path + "/delete", comment_id=by_text["0"]["comment_id"])  # the author of the post may
    bob.post(path + "/delete", 404, comment_id=by_text["1"]["comment_id"])
    bob.post(f"/posts/{post_id}/like", liked=True)
    bob.post(path + "/delete", 404, comment_id=f"like#{bob.id}")
    assert ann.get("/feed", include_own="true")["posts"][0]["comment_count"] == 3

    bob.post("/friends/block", target_user_id=cat.id)
    assert {c["author_name"] for c in cat.get(path)["comments"]} == {"cat"}
    assert {c["author_name"] for c in bob.get(path)["comments"]} == {"bob"}


def test_strangers_cannot_reach_a_post(ann, bob):
    post_id = ann.post("/posts", content="x")["post_id"]
    bob.get(f"/posts/{post_id}/comments", 404)
    bob.post(f"/posts/{post_id}/comments", 404, content="x")
    bob.post(f"/posts/{post_id}/like", 404, liked=True)
    bob.post(f"/posts/{post_id}/delete", 404)
    bob.call("PUT", f"/posts/{post_id}", {"content": "x"}, 404)


def test_transaction_conflicts_are_tried_again(ann, monkeypatch):
    import db
    client = db.resource().meta.client
    real, calls = client.transact_write_items, []

    def busy_twice(**kwargs):
        calls.append(1)
        if len(calls) < 3:
            raise client.exceptions.TransactionCanceledException(
                {"Error": {"Code": "TransactionCanceledException"}, "CancellationReasons": [{"Code": "TransactionConflict"}]}, "x")
        return real(**kwargs)

    monkeypatch.setattr(client, "transact_write_items", busy_twice)
    post_id = ann.post("/posts", content="x")["post_id"]
    ann.post(f"/posts/{post_id}/like", liked=True)
    assert len(calls) == 3


def test_file_relay(ann, bob, monkeypatch):
    import boto3
    import plans
    connect(ann, bob)
    s3 = boto3.client("s3")
    upload = ann.post("/files/upload", filename="../../a.txt", content_type="text/plain")
    key = upload["s3_key"]
    assert key.startswith(f"uploads/{ann.id}/") and key.endswith("/a.txt") and ".." not in key
    ann.post("/files/confirm", 400, s3_key=key)
    s3.put_object(Bucket="alpha-tross-files", Key=key, Body=b"hello")
    bob.post("/files/confirm", 404, s3_key=key)
    ann.post("/files/relay", 400, s3_key=key, target_user_id=bob.id)
    assert ann.post("/files/confirm", s3_key=key)["size_bytes"] == 5
    ann.post("/files/relay", s3_key=key, target_user_id=bob.id)
    [message] = bob.inbox()
    assert message["filename"] == "a.txt" and "X-Amz-Signature" in message["download_url"]
    assert "download_url" not in ann.inbox(box="sent")[0]

    monkeypatch.setitem(plans.PLANS["free"], "file_bytes", 4)
    ann.post("/files/relay", 413, s3_key=key, target_user_id=bob.id)


@pytest.mark.parametrize("path,body", [
    ("/relay", {"to_user_id": 5, "message": "x"}), ("/relay", {"to_user_id": "u"}),
    ("/posts", {"content": "x" * 2001}), ("/posts", {"content": "  "}), ("/discover", {"contacts": "x"}),
    ("/friends/respond", {"target_user_id": "u"}), ("/agents", {"agent_name": "x", "provider": "nope"}),
])
def test_bad_input_is_400_or_404(ann, path, body):
    assert local_aws.invoke("POST", path, ann.claims, None, json.dumps(body))["statusCode"] in (400, 404)


# --- MCP ---

def test_mcp_protocol(ann):
    result = ann.rpc("initialize", protocolVersion="2025-03-26")["result"]
    assert result["protocolVersion"] == "2025-03-26"
    names = {t["name"] for t in ann.rpc("tools/list")["result"]["tools"]}
    assert {"discover", "relay", "create_invite", "use_invite", "get_feed", "register_agent",
            "check_agent_path", "file_upload", "file_confirm", "file_relay"} <= names
    assert ann.rpc("ping")["result"] == {}
    assert ann.rpc("nope")["error"]["code"] == -32601
    assert ann.rpc("tools/call", name="nope")["error"]["code"] == -32602
    note = json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"})
    assert local_aws.invoke("POST", "/mcp", ann.claims, None, note)["statusCode"] == 202
    assert local_aws.invoke("POST", "/mcp", ann.claims, None, "{bad")["statusCode"] == 400
    ann.get("/mcp", 405)


def test_mcp_conversation(ann, bob):
    _, invite = ann.tool("create_invite")
    assert bob.tool("use_invite", token=invite["token"])[1]["status"] == "connected"
    ann.tool("register_agent", agent_name="Finn", provider="claude")
    assert ann.tool("relay", to_user_id=bob.id, from_agent="Finn", message="hi")[0] is False
    assert bob.tool("get_inbox", unread_only=True)[1]["messages"][0]["text"] == "hi"
    failed, error = ann.tool("relay", to_user_id="nobody", message="hi")
    assert failed and error["error"] == "relationship_not_connected"


def test_oauth_documents_are_public():
    def document(name):
        return json.loads(local_aws.invoke("GET", f"/.well-known/{name}", None)["body"])
    resource, server = document("oauth-protected-resource"), document("openid-configuration")
    assert resource["authorization_servers"] == [server["issuer"]]
    assert server["code_challenge_methods_supported"] == ["S256"]


# --- sign-up trigger ---

def _google_sign_up(existing_verified, google_verified="true"):
    import boto3
    import pre_signup
    cognito = boto3.client("cognito-idp")
    pool = cognito.create_user_pool(PoolName="p", UsernameAttributes=["email"])["UserPool"]["Id"]
    cognito.admin_create_user(UserPoolId=pool, Username="a@example.com", UserAttributes=[
        {"Name": "email", "Value": "a@example.com"}, {"Name": "email_verified", "Value": existing_verified}])
    cognito.admin_set_user_password(UserPoolId=pool, Username="a@example.com", Password="Passw0rd!x", Permanent=True)
    linked = []

    class Client:
        list_users = staticmethod(cognito.list_users)
        admin_link_provider_for_user = staticmethod(lambda **kwargs: linked.append(kwargs))

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(pre_signup.boto3, "client", lambda name: Client)
        event = pre_signup.handler({
            "triggerSource": "PreSignUp_ExternalProvider", "userPoolId": pool, "userName": "google_123",
            "request": {"userAttributes": {"email": "a@example.com", "email_verified": google_verified}},
            "response": {},
        }, None)
    assert event["response"]["autoConfirmUser"] is True
    return linked


def test_google_links_only_when_both_sides_are_verified():
    [link] = _google_sign_up("true")
    assert link["SourceUser"] == {"ProviderName": "Google", "ProviderAttributeName": "Cognito_Subject",
                                  "ProviderAttributeValue": "123"}
    assert _google_sign_up("false") == []
    assert _google_sign_up("true", google_verified="false") == []


# --- web app ---

def test_overview_matches_the_single_endpoints(ann, bob):
    connect(ann, bob)
    ann.post("/agents", agent_name="A", provider="claude")
    for _ in range(3):
        bob.post("/relay", to_user_id=ann.id, message="x")
    ann.post("/messages/read", message_id=ann.inbox()[0]["message_id"])
    assert ann.get("/overview") == {
        "me": ann.get("/me"), "friends": ann.get("/friends"), "agents": ann.get("/agents")["agents"], "unread": 2}


def test_web_app_calls_only_existing_routes():
    script = "\n".join(f.read_text(encoding="utf-8") for f in (local_aws.ROOT / "web/src").rglob("*.js*"))
    calls = re.findall(r'api\("(\w+)", ["`]([^"`?]+)', script)
    assert len(calls) > 10
    for method, path in calls:
        path = re.sub(r"\$\{.*?\}", "x", path)
        assert any(r[0] == method and r[2].fullmatch(path) for r in local_aws.ROUTES), (method, path)
