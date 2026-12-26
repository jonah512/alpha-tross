"""Runs the Lambda handlers in this process, with routes, tables and bucket taken from template.yaml.

Used by the tests and by dev/server.py. AWS is simulated in memory by moto: nothing here
touches a real account.
"""
import importlib
import os
import re
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT), str(ROOT / "handlers"), str(ROOT / "layers/common/python")]

os.environ.update(
    AWS_ACCESS_KEY_ID="local", AWS_SECRET_ACCESS_KEY="local", AWS_SESSION_TOKEN="local",
    AWS_DEFAULT_REGION="us-east-1", S3_BUCKET="alpha-tross-files",
    WEB_BASE_URL="http://localhost:3000", PUBLIC_API_URL="http://localhost:3000/api",
    COGNITO_DOMAIN="https://login.example", COGNITO_ISSUER="https://issuer.example/pool",
)
os.environ.pop("AWS_PROFILE", None)


class _Loader(yaml.SafeLoader):
    """Reads CloudFormation YAML; the !Tags keep only their argument."""


def _tag(loader, suffix, node):
    if isinstance(node, yaml.ScalarNode):
        return node.value
    if isinstance(node, yaml.SequenceNode):
        return loader.construct_sequence(node, deep=True)
    return loader.construct_mapping(node, deep=True)


_Loader.add_multi_constructor("!", _tag)
TEMPLATE = yaml.load((ROOT / "template.yaml").read_text(encoding="utf-8"), _Loader)


def create_storage() -> None:
    import boto3

    client = boto3.client("dynamodb")
    for resource in TEMPLATE["Resources"].values():
        if resource["Type"] == "AWS::DynamoDB::Table":
            table = dict(resource["Properties"])
            if "StreamSpecification" in table:  # CloudFormation leaves out what the API requires
                table["StreamSpecification"] = {"StreamEnabled": True, **table["StreamSpecification"]}
            client.create_table(**table)
    boto3.client("s3").create_bucket(Bucket=os.environ["S3_BUCKET"])


def _routes():
    for resource in TEMPLATE["Resources"].values():
        if resource["Type"] != "AWS::Serverless::Function":
            continue
        module, _, function = resource["Properties"]["Handler"].rpartition(".")
        for event in resource["Properties"].get("Events", {}).values():
            if event["Type"] != "Api":
                continue
            props = event["Properties"]
            pattern = re.sub(r"\\{(\w+)\\}", r"(?P<\1>[^/]+)", re.escape(props["Path"]))
            public = props.get("Auth", {}).get("Authorizer") == "NONE"
            yield props["Method"], props["Path"], re.compile(pattern), module, function, public


ROUTES = list(_routes())


def invoke(method: str, path: str, claims: dict | None, query: dict | None = None, body: str | None = None) -> dict:
    """Route one request as API Gateway would, and return the Lambda response."""
    for route_method, resource, pattern, module, function, public in ROUTES:
        match = pattern.fullmatch(path)
        if route_method != method or not match:
            continue
        if not public and not claims:
            return {"statusCode": 401, "headers": {}, "body": '{"message":"Unauthorized"}'}
        return getattr(importlib.import_module(module), function)({
            "httpMethod": method, "resource": resource, "path": path,
            "pathParameters": match.groupdict() or None,
            "queryStringParameters": query or None,
            "requestContext": {"authorizer": {"claims": claims}} if claims else {},
            "body": body,
        }, None)
    return {"statusCode": 403, "headers": {}, "body": '{"message":"Missing Authentication Token"}'}
