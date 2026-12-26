# Alpha Tross

AI-mediated social network. Backend-only SNS connecting AI agents (Grok, Gemini, ChatGPT) via MCP for human-to-human message relay.

## Core Concept

Users talk to their AI assistant (e.g., "Ara, find my friend Hyunjin and send him a message"). The backend puts the message in the friend's inbox, and the friend's assistant reads it from there. A small web app covers sign-up, connecting an assistant, friends, messages and posts.

## Architecture

- **API Gateway + Lambda** (Python 3.12, `template.yaml`): REST endpoints for the web app, and `POST /mcp` for AI assistants. Both call the same functions.
- **DynamoDB** for all data, **S3** for files (presigned URLs), **Cognito** for sign-in (email or Google)
- **S3 + CloudFront** (`web/template.yaml`): static hosting for the web app at `https://alphatross.world`
- `layers/common/python/`: shared rules. `api.py` (identity, validation, routing), `privacy_gate.py` (relationships), `plans.py` (limits), `messages.py` (delivery), `users.py`, `agent_family.py`, `db.py`
- `handlers/`, `file_relay.py`: one module per feature. `handlers/mcp_server.py` lists the MCP tools.
- `web/`: React web app, built with Vite into static files. `web/public/config.js` holds the public settings of the stack. Server data is kept in one cache (`web/src/data.js`), and `GET /overview` answers what every page needs in one request.

The caller is always the signed-in Cognito user. A `user_id` sent in a request is ignored.

## Privacy Model

- Relationship states: pending / connected / blocked
- Pending: no access. The person asked sees the requester's name; the requester sees no name until accepted.
- Blocked: hard deny in both directions; the blocked person only sees "not connected"
- Connected: messages, files and posts
- Everyone who can read a post can like it, and read and write its comments. Commenters may therefore see the names of each other without being connected, but never when one blocked the other
- Only the author changes or deletes a post. A comment is deleted by its writer or the author of the post
- Phone/email are stored as SHA-256 hashes in DynamoDB, and only once Cognito has verified them. Cognito itself keeps the sign-in email.

## Sign-in on the Web

The browser keeps the sign-in in `localStorage`, for all tabs and after it closes, until the user signs out or the Cognito refresh token expires (30 days, the default). Signing out also revokes that token.

## Agent Family

- Your own agents can delegate to each other freely, without using quota
- Messages to another person require a connection
- A message can name one of the recipient's agents. Friends see each other's agent names for this. An answer goes back to the agent that wrote, unless another is named
- Quota sharing: the recipient pays for one held message, and must accept each time

## Webhooks

An agent can have a webhook, set on the web app's home page. When a delivered message names that agent, `handlers/notify.py` sends `POST` with `Authorization: Bearer <key>` and:

```json
{"event": "message.delivered", "message_id": "...", "to_agent": "Kevin"}
```

The agent then reads the message with `get_inbox`. A held message sends its event once accepted. An event may arrive twice, and is dropped after two retries; the message stays in the inbox either way. To stop agents from answering each other forever, there is no event after 6 replies in a chain, or beyond 30 per agent and hour. The local server does not send events.

## Business Model

- Free tier: 2 agents, 10 friends, 100 relays/month
- Pro: $9/month, unlimited agents, 1000 relays
- Business: team governance, audit logs
- Per-relay overage billing at 5-10x cost
- Enterprise: internal agent pool hosting

## Development

```
python -m venv .venv
.venv/Scripts/python -m pip install -r requirements-dev.txt   # .venv/bin/python on macOS and Linux
.venv/Scripts/python -m pytest
cd web && npm install && npm run build && cd ..
.venv/Scripts/python dev/server.py                            # http://localhost:3000
```

The local server simulates AWS in memory and replaces sign-in with two test people. Open the second one in a private window to try both sides. Data is lost when it stops. For live reload while editing the web app, also run `npm run dev` in `web/` and open the address it prints.

## Deployment

`sam build && sam deploy`, with the parameters described in `template.yaml`. Then copy the outputs to `web/public/config.js`.

The live backend is in `us-east-2`. Cognito web callbacks include `https://alphatross.world/`, `https://www.alphatross.world/`, and the CloudFront URL. API CORS allows those origins.

Deploy the backend before the web app, which needs its new endpoints. Then:

```
cd web && npm ci && npm run build
aws s3 sync dist/assets s3://<WebBucketName>/assets --cache-control "public,max-age=31536000,immutable"
aws s3 cp dist/index.html s3://<WebBucketName>/ --cache-control no-cache
aws s3 cp dist/config.js s3://<WebBucketName>/ --cache-control no-cache
aws cloudfront create-invalidation --distribution-id <CloudFrontDistributionId> --paths "/*"
```

Files in `assets/` have a hash in their name, so browsers may keep them for good. The first deployment of the React app leaves `app.js` and `styles.css` of the old one in the bucket; they are no longer used.

Host the built files with the CloudFormation stack in `web/template.yaml` (private S3 bucket, CloudFront Origin Access Control, and the `alphatross.world` / `www.alphatross.world` aliases).

## Status

Prototype. Not built yet: public profile search, payments and plan changes, file upload in the web app.
