"""Cognito PreSignUp trigger: link a Google sign-in to the existing account with the same email."""
import boto3


def handler(event, context):
    if event.get("triggerSource") != "PreSignUp_ExternalProvider":
        return event

    event["response"]["autoConfirmUser"] = True
    attributes = event["request"]["userAttributes"]
    email = attributes.get("email", "").strip().lower()
    provider, _, subject = event["userName"].partition("_")
    if not email or not subject or str(attributes.get("email_verified", "")).lower() != "true":
        return event

    cognito = boto3.client("cognito-idp")
    quoted = email.replace("\\", "\\\\").replace('"', '\\"')
    users = cognito.list_users(UserPoolId=event["userPoolId"], Filter=f'email = "{quoted}"')["Users"]
    for user in users:
        verified = any(a["Name"] == "email_verified" and a["Value"] == "true" for a in user["Attributes"])
        # Only an account whose owner proved the address. Otherwise someone could register your
        # email first, and keep password access to the account you later enter with Google.
        if user["UserStatus"] == "CONFIRMED" and verified:
            cognito.admin_link_provider_for_user(
                UserPoolId=event["userPoolId"],
                DestinationUser={"ProviderName": "Cognito", "ProviderAttributeValue": user["Username"]},
                SourceUser={
                    "ProviderName": "Google" if provider.lower() == "google" else provider,
                    "ProviderAttributeName": "Cognito_Subject",
                    "ProviderAttributeValue": subject,
                },
            )
            break
    return event
