# Security Policy

## Supported Versions

This project is experimental and currently supports only the latest code on the default branch.

This repository was created with generative AI assistance. Treat all code and documentation as requiring local review and validation before operational use.

## Reporting a Vulnerability

Please report suspected vulnerabilities privately instead of opening a public issue with exploit details.

Preferred reporting path:

- Use GitHub private vulnerability reporting if it is enabled for the repository.
- Otherwise, open a public issue that says you have a security report to share, but do not include secrets, exploit payloads, or sensitive operational details.

When reporting, include:

- Affected version or commit.
- Configuration details needed to reproduce the issue.
- Impact and expected vs. actual behavior.
- Minimal reproduction steps, with any secrets redacted.

## Security Expectations

- This proxy is intended for local use and binds to `127.0.0.1` by default.
- Review and test the code in your own environment before depending on it, especially after AI-assisted changes.
- Do not expose it directly to the internet.
- Set `COPILOT_CLAUDE_PROXY_KEY` for routine local use.
- Treat prompts, responses, tool inputs, tool outputs, logs, and state directories as potentially sensitive.
- Prefer the OS credential store for Copilot authentication. Do not publish `~/.copilot-claude-proxy` or any environment files.

## Disclosure

The project maintainers will review valid reports and coordinate fixes when possible. Public disclosure should wait until a fix or mitigation is available, unless there is active exploitation or another urgent user-protection reason.