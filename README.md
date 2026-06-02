# Copilot Claude Proxy

Languages: English | [日本語](README.ja.md)

Copilot Claude Proxy is an experimental local gateway that exposes an Anthropic Messages-compatible API and forwards requests to GitHub Copilot models through the official `@github/copilot-sdk` package.

The main target is Claude Code gateway usage. The proxy runs on your machine, accepts Claude Code-style Anthropic Messages requests, translates them into a Copilot SDK session, and returns Anthropic-shaped responses.

This is not an official Anthropic or GitHub product. It is intended for people who already have access to GitHub Copilot and Claude Code, and only in environments where the relevant terms and organization policies allow this kind of local gateway.

This repository was created with generative AI assistance. Please review the code and validate it carefully in your own local environment before relying on it for regular work or sharing it with others.

## What It Supports

- `POST /v1/messages` for non-streaming and streaming Anthropic Messages-style turns.
- `POST /v1/messages/count_tokens` with an approximate token count for Claude Code compatibility.
- `GET /v1/models` for Claude Code model discovery.
- `GET /health` for local readiness checks.
- Anthropic text, system prompt, tool declaration, `tool_use`, and `tool_result` translation.
- Copilot model aliases for Claude Code model pickers that only show `claude*` or `anthropic*` model IDs.

## Requirements

- Node.js 20 or newer.
- A GitHub account with GitHub Copilot access, subject to your plan, quota, billing, and organization policy.
- A working GitHub/Copilot authentication setup for `@github/copilot-sdk`.
- Claude Code, if you want to use this as a Claude Code gateway.

## Install

```powershell
npm install
npm run build
```

Install Claude Code separately if the `claude` command is not already available:

```powershell
npm install -g @anthropic-ai/claude-code
claude --version
```

On Windows, the command shim is normally created under `%APPDATA%\npm`. If PowerShell still says `claude` is not recognized after installation, open a new terminal and make sure the output of `npm config get prefix` is on your `PATH`.

## Authenticate

This project does not use `npm auth`, `npm exec`, or `npx` for login. Authenticate GitHub Copilot with the Copilot CLI that was already installed into this project's `node_modules` by `npm install`. Run the local `auth` script from your normal terminal so the device-code prompt is printed there directly.

The `auth` script executes `node scripts/copilot-auth.mjs`, which launches `node_modules/@github/copilot/npm-loader.js login`. It does not download or execute a fresh package at login time.

The recommended local setup is OAuth device-flow login using the same state directory that this proxy will use:

PowerShell:

```powershell
npm run -s auth
```

macOS/Linux shell:

```bash
npm run -s auth
```

Follow the browser/device-code instructions shown by the CLI. The script sets `COPILOT_HOME` to `COPILOT_CLAUDE_STATE_DIR`, but it leaves the OS credential store enabled. On Windows this should use the Windows credential store rather than putting the token in the project state directory.

If Copilot CLI asks whether it may store credentials in plaintext, answer no unless you explicitly accept that risk. The `auth` script checks for common plaintext token patterns after login and exits with a warning if it finds one.

If you previously authenticated with an older version of this project that forced plaintext storage, delete `~/.copilot-claude-proxy/config.json` and run `npm run -s auth` again.

For GitHub Enterprise Cloud with data residency, pass the host through to the script:

```powershell
npm run -s auth -- --host https://example.ghe.com
```

For headless automation, Copilot CLI can also read a token from `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, or `GITHUB_TOKEN`, in that order. Use a fine-grained PAT with the `Copilot Requests` permission. Classic `ghp_` personal access tokens are not supported by the Copilot CLI.

Copilot usage may count against your plan's quotas or billing. Check your account or organization settings before relying on this for regular work.

If startup fails with `Not authenticated. Please authenticate first.`, run the login command above again and make sure `COPILOT_CLAUDE_STATE_DIR` points at the same directory when starting the proxy.

## Run

PowerShell:

```powershell
$env:COPILOT_CLAUDE_STATE_DIR = "$HOME\.copilot-claude-proxy"
$env:COPILOT_CLAUDE_PROXY_KEY = "replace-with-a-local-secret"
npm start
```

macOS/Linux shell:

```bash
export COPILOT_CLAUDE_STATE_DIR="$HOME/.copilot-claude-proxy"
export COPILOT_CLAUDE_PROXY_KEY="replace-with-a-local-secret"
npm start
```

By default, the server binds to `127.0.0.1:4141`.

Check that it is running:

```powershell
curl.exe http://127.0.0.1:4141/health -H "Authorization: Bearer $env:COPILOT_CLAUDE_PROXY_KEY"
curl.exe http://127.0.0.1:4141/v1/models -H "Authorization: Bearer $env:COPILOT_CLAUDE_PROXY_KEY"
```

## Claude Code Setup

Start the proxy in one terminal. In another terminal, point Claude Code at it:

Use the same secret value you set as `COPILOT_CLAUDE_PROXY_KEY` in the proxy terminal. Environment variables are per-terminal, so copy the value instead of relying on `$env:COPILOT_CLAUDE_PROXY_KEY` being available here.

If `claude` is not recognized, install Claude Code first:

```powershell
npm install -g @anthropic-ai/claude-code
```

PowerShell:

```powershell
$env:ANTHROPIC_BASE_URL = "http://127.0.0.1:4141"
$env:ANTHROPIC_AUTH_TOKEN = "replace-with-a-local-secret"
$env:CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY = "1"
claude
```

macOS/Linux shell:

```bash
export ANTHROPIC_BASE_URL="http://127.0.0.1:4141"
export ANTHROPIC_AUTH_TOKEN="replace-with-a-local-secret"
export CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY="1"
claude
```

You can also set `ANTHROPIC_MODEL` explicitly if you do not want to rely on model discovery.

## Model Mapping

Claude Code may send model names that do not exactly match Copilot model IDs. The proxy resolves models in this order:

1. `default` or an empty model uses the resolved default Copilot model.
2. `claude-copilot-<model-id>` strips the synthetic prefix and uses `<model-id>` when available.
3. `copilot-claude.config.json` and `COPILOT_MODEL_MAP` map request model names to Copilot model IDs. Environment variables override the config file.
4. Direct Copilot model IDs are used when available.
5. `sonnet`, `opus`, and `haiku` aliases use their family-specific environment variables or fall back to the default.

You can copy the example config and edit model preferences without putting them in shell startup files:

```powershell
Copy-Item copilot-claude.config.example.json copilot-claude.config.json
```

Example config:

```json
{
	"defaultModel": "claude-sonnet-4.6",
	"modelMap": {
		"sonnet": "claude-sonnet-4.6",
		"opus": "claude-opus-4.8",
		"fast": "gpt-5-mini"
	},
	"familyModels": {
		"sonnet": "claude-sonnet-4.6",
		"opus": "claude-opus-4.8",
		"haiku": "claude-haiku-4.5"
	}
}
```

Environment variable example:

```powershell
$env:COPILOT_DEFAULT_MODEL = "claude-sonnet-4.5"
$env:COPILOT_MODEL_MAP = '{"sonnet":"claude-sonnet-4.5","fast":"gpt-5"}'
$env:COPILOT_SONNET_MODEL = "claude-sonnet-4.5"
$env:COPILOT_OPUS_MODEL = "gpt-5"
```

For model discovery, Copilot models whose IDs do not start with `claude` or `anthropic` are exposed as `claude-copilot-<model-id>` so they can appear in Claude Code's picker.

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `COPILOT_CLAUDE_HOST` | `127.0.0.1` | Bind host. A proxy key is required when binding outside loopback. |
| `COPILOT_CLAUDE_PORT` | `4141` | Bind port. `PORT` is also accepted. |
| `COPILOT_CLAUDE_PROXY_KEY` | unset | Local API key accepted through `Authorization: Bearer ...` or `x-api-key`. Recommended even on loopback. |
| `COPILOT_CLAUDE_STATE_DIR` | `~/.copilot-claude-proxy` | Copilot SDK state directory. Keep it private. |
| `COPILOT_CLAUDE_WORKDIR` | current directory | Working directory passed to Copilot SDK sessions. |
| `COPILOT_CLAUDE_TIMEOUT_MS` | `600000` | Per-turn wait timeout. |
| `COPILOT_CLAUDE_REQUEST_LIMIT_BYTES` | `52428800` | Maximum JSON request body size. |
| `COPILOT_CLAUDE_LOG_LEVEL` | `error` | Copilot SDK log level. Higher verbosity may expose prompt content in logs. |
| `COPILOT_CLAUDE_CONFIG` | `./copilot-claude.config.json` when present | Optional model config JSON path. Use `copilot-claude.config.example.json` as a template. |
| `COPILOT_DEFAULT_MODEL` | first available Sonnet, GPT, or listed model | Default Copilot model ID. |
| `COPILOT_MODEL_MAP` | `{}` | JSON object mapping incoming model names to Copilot model IDs. Overrides `modelMap` in the config file. |
| `COPILOT_SONNET_MODEL` | auto | Copilot model ID for Sonnet aliases. |
| `COPILOT_OPUS_MODEL` | auto | Copilot model ID for Opus aliases. |
| `COPILOT_HAIKU_MODEL` | auto | Copilot model ID for Haiku aliases. |

## Security Notes

- The proxy is designed for local use. Do not expose it directly to the internet.
- Set `COPILOT_CLAUDE_PROXY_KEY` for day-to-day use. The key is required automatically when `COPILOT_CLAUDE_HOST` is not loopback.
- If your environment requires binding outside loopback, put the service behind TLS, network allowlists, rate limits, request logging policy, and operational monitoring.
- Prompts, responses, tool inputs, and tool results can be forwarded to GitHub Copilot through the SDK. Review your data handling requirements before use.
- Keep `COPILOT_CLAUDE_STATE_DIR` private. If you configure it inside this repository, add that path to `.gitignore`.
- The `auth` script prefers the OS credential store. If `~/.copilot-claude-proxy/config.json` contains a token, delete it and authenticate again.
- Treat `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, and `GITHUB_TOKEN` as secrets if you use token-based authentication.
- Avoid `debug` or `all` logging when prompts may contain sensitive data.
- The proxy rejects Copilot SDK permission requests and disables built-in and MCP tools for SDK sessions. It only declares tools that arrive in the Anthropic request, but callers still need to treat tool input and output as untrusted data.
- Run the validation commands below before publishing changes.

## Validation

Because this repository was created with generative AI assistance, do not treat the checked-in code or documentation as independently audited. Before using or publishing changes, run at least:

```powershell
npm run build
npm audit
```

For a local end-to-end smoke test with Claude Code, start the proxy and run a short non-interactive prompt:

```powershell
$env:ANTHROPIC_BASE_URL = "http://127.0.0.1:4141"
$env:ANTHROPIC_AUTH_TOKEN = "replace-with-a-local-secret"
$env:CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY = "1"
claude -p "Reply with exactly proxy-ok and no other text." --model sonnet --output-format text --no-session-persistence
```

Optional local secret-pattern scan with ripgrep:

```powershell
rg -n "ghp_|github_pat_|sk-[A-Za-z0-9]|AKIA[0-9A-Z]{16}|BEGIN .*PRIVATE KEY|xox[baprs]-|AIza" . --glob "!node_modules" --glob "!dist"
```

## Limitations

- This is a compatibility gateway, not a complete Anthropic API implementation.
- Token counting is estimated from rendered text and does not use Anthropic's tokenizer.
- Image blocks are rendered as textual media placeholders; image data is not forwarded as native multimodal input.
- Model availability depends on the authenticated Copilot account and the SDK.
- The service does not provide TLS, persistent audit logs, rate limiting, or multi-user isolation.
- Tool-call continuity depends on Claude Code session headers. Generic clients should provide stable session headers if they use tools across turns.

## Development

```powershell
npm run dev
npm run build
npm start
```

The project is intentionally small:

- `src/server.ts` contains the HTTP server, request translation, model mapping, streaming response handling, and tool-call bridge.
- `tsconfig.json` builds TypeScript to `dist/`.
- `package-lock.json` pins dependency versions for repeatable installs.

## Publishing Checklist

- Review `repository`, `bugs`, and `homepage` in `package.json` if publishing under a different GitHub owner or organization.
- Keep `private: true` if this should not be published to npm.
- Add CI that runs `npm ci`, `npm run build`, and `npm audit`.
- Keep `SECURITY.md` up to date if vulnerability reporting expectations change.

## License

MIT. See [LICENSE](LICENSE).