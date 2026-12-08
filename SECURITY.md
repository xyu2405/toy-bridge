# Security

- Never commit `.env`, room numbers, setup passwords, MCP bearer tokens or account credentials.
- Rotate a secret immediately if it appears in a screenshot, chat, issue, log or Git commit.
- Expose `/mcp` and `/setup` only through HTTPS. Keep the container port bound to localhost.
- Use this bridge only with a current, explicit session authorization for the account and device owner.
- Treat `requiresPhysicalStop: true` or `motionState: unknown` as an emergency: use the physical power button.
- Report suspected leaks privately to the repository owner; do not open a public issue containing secrets.
