# Security policy

## Reporting a vulnerability

Do not open a public issue, discussion or pull request for a vulnerability, and never post credentials or customer data anywhere public.

Where to report depends on where the problem is:

- **This MCP server** (the code in this repository): use GitHub's private vulnerability reporting. Open the repository's **Security** tab, choose **Advisories**, then **Report a vulnerability**.
- **The EcoStruxure™ Building Data Platform itself** (its REST API, GraphQL API, portal or any other platform service): report it through the Schneider Electric vulnerability reporting portal, which reaches the Schneider Electric Product Security Incident Response Team (PSIRT): <https://www.se.com/ww/en/work/support/cybersecurity/report-a-vulnerability.jsp>
- **Not sure which one?** Use the PSIRT portal. PSIRT will route it.

Include the affected version, a description of the impact, and reproduction steps that use fictional data. For a platform issue, also say which environment (UAT or production) you saw it in and roughly when.

For how Schneider Electric handles reports, see [Cybersecurity Support](https://www.se.com/ww/en/work/support/cybersecurity/overview.jsp) and [Security Notifications](https://www.se.com/ww/en/work/support/cybersecurity/security-notifications.jsp).

## Credentials

The `BDP_*` credentials and `MCP_AUTH_TOKEN` are bearer credentials: anything that holds one acts as you, and there is no second factor.

- Read them from the environment or a secret store. Never commit them, and never pass them as command-line arguments (arguments land in shell history and process listings).
- Keep them out of logs and issue reports. This server does not echo request headers or upstream response bodies in its errors; keep it that way when you change it.
- Use one credential per application, so one can be rotated without stopping the others.
- If a credential reaches a public repository, a ticket or a chat log, tell your Schneider Electric representative rather than rotating it quietly. The platform side needs revoking too.

## Safety defaults

The server starts read-only (`MCP_READ_ONLY=true`) and never deletes anything unless `MCP_ALLOW_DESTRUCTIVE=true` is also set. See the safety section of the [README](README.md) before you enable writes. When you use the HTTP transport, set `MCP_AUTH_TOKEN` and bind to a trusted interface.

## Responsibility for your own deployment

This is a community project, not a supported Schneider Electric product. If you fork it or build on it, you are responsible for fixing vulnerabilities in your own code, watching your dependencies for known CVEs, and validating data you receive from the platform before you act on it.
