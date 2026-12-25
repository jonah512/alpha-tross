# Alpha Tross - DynamoDB connection helper
import boto3
import os

dynamodb = boto3.resource("dynamodb")

def get_table(name: str):
    return dynamodb.Table(name)

# Table names (set via environment or defaults)
USERS_TABLE = os.environ.get("USERS_TABLE", "alpha-tross-users")
RELATIONSHIPS_TABLE = os.environ.get("RELATIONSHIPS_TABLE", "alpha-tross-relationships")
POSTS_TABLE = os.environ.get("POSTS_TABLE", "alpha-tross-posts")
AGENTS_TABLE = os.environ.get("AGENTS_TABLE", "alpha-tross-agents")
INVITES_TABLE = os.environ.get("INVITES_TABLE", "alpha-tross-invites")
QUOTA_TABLE = os.environ.get("QUOTA_TABLE", "alpha-tross-quota")
