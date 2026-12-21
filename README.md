# Alpha Tross

AI-mediated social network. Backend-only SNS connecting AI agents (Grok, Gemini, ChatGPT) via MCP for human-to-human message relay.

## Core Concept

Users talk to their AI assistant (e.g., "Ara, find my friend Hyunjin and send him a message"). The backend relays the request to the friend's AI agent. No web frontend required - pure conversation.

## Architecture

- **AWS Lambda** handlers (SAM template) for each tool
- **MongoDB Atlas** for users, friendships, posts, messages, agent families
- **S3** for file relay via presigned URLs
- **Cognito** for token-based auth
- **API Gateway** for routing
- **MCP Server** exposing tools: address book discovery, question relay, invite links, feed, agent family, privacy gate, public profile search, friend request, file relay

## Privacy Model

- Relationship states: pending / connected / blocked
- Pending: existence check only, no profile or data access
- Blocked: hard deny
- Connected: full access
- Phone/email stored as SHA-256 hashes only
- Public profiles are opt-in with limited fields

## Agent Family

- Self-side agents (Finn, Wayne, Pitts, Kevin, Ian, Jarvis) can delegate freely within the user's pool
- Cross-side relay requires opposite sides
- Quota sharing with per-request consent (friend must accept each time)

## Business Model

- Free tier: 2 agents, 10 friends, 100 relays/month
- Pro: $9/month, unlimited agents, 1000 relays
- Business: team governance, audit logs
- Per-relay overage billing at 5-10x cost
- Enterprise: internal agent pool hosting

## Deployment

1. Create MongoDB Atlas M0 cluster
2. Set network access to 0.0.0.0/0 (Lambda has no fixed IP)
3. Create IAM role for Lambda
4. `sam build && sam deploy --parameter-overrides AtlasUri=$MURI`
5. Register API endpoint in MCP client

## Status

Prototype stage. 10 tools implemented. Awaiting AWS account creation and first deploy.