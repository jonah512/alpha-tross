// Public settings of the deployed stack (see the CloudFormation outputs). No secrets belong here.
// dev/server.py serves its own version of this file.
window.ALPHA_TROSS = {
  apiUrl: "https://p3chrkkdkc.execute-api.us-east-1.amazonaws.com/prod",
  mcpUrl: "https://p3chrkkdkc.execute-api.us-east-1.amazonaws.com/prod/mcp",
  cognitoDomain: "https://alpha-tross-auth-615894661206.auth.us-east-1.amazoncognito.com",
  clientId: "1cridtftrdcc5ki1dgsshc3h2j",
  mcpClientId: "", // McpClientId output, once the stack has it
};
