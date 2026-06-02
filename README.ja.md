# Copilot Claude Proxy

言語: [English](README.md) | 日本語

Copilot Claude Proxy は、Anthropic Messages 互換のローカル API を立て、公式の `@github/copilot-sdk` 経由で GitHub Copilot のモデルへリクエストを渡す実験的な gateway です。

主な対象は Claude Code の gateway 利用です。この proxy は手元のマシンで動作し、Claude Code 形式の Anthropic Messages リクエストを Copilot SDK session に変換し、Anthropic 形式に近いレスポンスとして返します。

これは Anthropic または GitHub の公式プロダクトではありません。GitHub Copilot と Claude Code を利用できる方が、関連する契約、利用条件、所属組織のポリシーでこのようなローカル gateway 利用が許可されている範囲で使うことを想定しています。

この repository は生成AIの支援を受けて作成されています。日常的な利用や第三者への共有の前に、コードとドキュメントを読み、手元の環境で十分に検証してください。

## 対応範囲

- `POST /v1/messages`: Anthropic Messages 形式の通常応答と streaming 応答。
- `POST /v1/messages/count_tokens`: Claude Code 互換のための概算 token count。
- `GET /v1/models`: Claude Code の model discovery 用モデル一覧。
- `GET /health`: ローカル起動確認。
- Anthropic の text、system prompt、tool declaration、`tool_use`、`tool_result` の変換。
- `claude*` または `anthropic*` の model ID だけを表示する Claude Code picker 向けの Copilot model alias。

## 必要条件

- Node.js 20 以上。
- GitHub Copilot を利用できる GitHub アカウント。plan、quota、billing、所属組織の policy に従ってください。
- `@github/copilot-sdk` が利用できる GitHub/Copilot 認証状態。
- Claude Code gateway として使う場合は Claude Code。

## インストール

```powershell
npm install
npm run build
```

`claude` command がまだ使えない場合は、Claude Code を別途インストールしてください。

```powershell
npm install -g @anthropic-ai/claude-code
claude --version
```

Windows では通常、command shim は `%APPDATA%\npm` 配下に作られます。インストール後も PowerShell で `claude` が認識されない場合は、新しい terminal を開き、`npm config get prefix` の出力先が `PATH` に含まれていることを確認してください。

## 認証

この project は login に `npm auth`、`npm exec`、`npx` を使いません。GitHub Copilot の認証には、`npm install` によってこの project の `node_modules` に入った Copilot CLI を使います。普段使っている terminal から local の `auth` script を実行すると、device-code prompt がその terminal に直接表示されます。

`auth` script は `node scripts/copilot-auth.mjs` を実行し、その中で `node_modules/@github/copilot/npm-loader.js login` を起動します。login 時に新しい package を download して実行するものではありません。

ローカル利用では、この proxy が使う state directory と同じ場所に OAuth device-flow login を保存する方法を推奨します。

PowerShell:

```powershell
npm run -s auth
```

macOS/Linux shell:

```bash
npm run -s auth
```

CLI に表示される browser/device-code の手順に従ってください。この script は `COPILOT_HOME` を `COPILOT_CLAUDE_STATE_DIR` に合わせますが、OS credential store は有効なままにします。Windows では通常、token は Windows credential store に保存され、project state directory へ平文保存されません。

Copilot CLI が credentials を plaintext で保存してよいか聞いてきた場合は、そのリスクを明確に受け入れる場合を除き、no を選んでください。`auth` script は login 後に一般的な plaintext token pattern を検知し、見つかった場合は warning を出して終了します。

古い version のこの project で plaintext 保存を強制して認証したことがある場合は、`~/.copilot-claude-proxy/config.json` を削除してから `npm run -s auth` をもう一度実行してください。

GitHub Enterprise Cloud with data residency を使う場合は、script に host を渡します。

```powershell
npm run -s auth -- --host https://example.ghe.com
```

headless automation では、Copilot CLI は `COPILOT_GITHUB_TOKEN`、`GH_TOKEN`、`GITHUB_TOKEN` の順で token を読み取れます。`Copilot Requests` permission を有効にした fine-grained PAT を使ってください。classic `ghp_` personal access token は Copilot CLI ではサポートされません。

Copilot の利用は plan の quota や billing に影響する場合があります。日常的な利用に入る前に、account または organization の設定をご確認ください。

起動時に `Not authenticated. Please authenticate first.` が出る場合は、上の login command をもう一度実行し、proxy 起動時の `COPILOT_CLAUDE_STATE_DIR` が同じ directory を指していることを確認してください。

## 起動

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

既定では `127.0.0.1:4141` に bind します。

起動確認:

```powershell
curl.exe http://127.0.0.1:4141/health -H "Authorization: Bearer $env:COPILOT_CLAUDE_PROXY_KEY"
curl.exe http://127.0.0.1:4141/v1/models -H "Authorization: Bearer $env:COPILOT_CLAUDE_PROXY_KEY"
```

## Claude Code 設定

1 つ目のターミナルで proxy を起動します。別ターミナルで Claude Code を proxy に向けます。

proxy 側 terminal で `COPILOT_CLAUDE_PROXY_KEY` に設定した値と同じ値を使ってください。環境変数は terminal ごとに分かれるため、ここでは `$env:COPILOT_CLAUDE_PROXY_KEY` が引き継がれている前提にせず、同じ値を貼り付けます。

`claude` が認識されない場合は、先に Claude Code をインストールしてください。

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

model discovery に頼らない場合は、`ANTHROPIC_MODEL` を明示的に設定できます。

## モデルマッピング

Claude Code が送る model 名と Copilot model ID が一致しない場合があります。この proxy は次の順で model を解決します。

1. `default` または空の model は、解決済みの default Copilot model を使います。
2. `claude-copilot-<model-id>` は synthetic prefix を外し、`<model-id>` が利用可能ならそれを使います。
3. `copilot-claude.config.json` と `COPILOT_MODEL_MAP` で request model 名を Copilot model ID に変換します。環境変数は config file より優先されます。
4. 利用可能な Copilot model ID が直接指定されていればそれを使います。
5. `sonnet`、`opus`、`haiku` alias は family-specific な環境変数を使い、未設定なら default に fallback します。

example config をコピーすると、shell startup file に書かずに model preference を編集できます。

```powershell
Copy-Item copilot-claude.config.example.json copilot-claude.config.json
```

設定例:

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

環境変数の例:

```powershell
$env:COPILOT_DEFAULT_MODEL = "claude-sonnet-4.5"
$env:COPILOT_MODEL_MAP = '{"sonnet":"claude-sonnet-4.5","fast":"gpt-5"}'
$env:COPILOT_SONNET_MODEL = "claude-sonnet-4.5"
$env:COPILOT_OPUS_MODEL = "gpt-5"
```

model discovery では、`claude` または `anthropic` で始まらない Copilot model ID を `claude-copilot-<model-id>` として公開します。これにより Claude Code の picker に表示されやすくなります。

## 設定

| 環境変数 | 既定値 | 説明 |
| --- | --- | --- |
| `COPILOT_CLAUDE_HOST` | `127.0.0.1` | bind host。loopback 以外に bind する場合は proxy key が必須です。 |
| `COPILOT_CLAUDE_PORT` | `4141` | bind port。`PORT` も利用できます。 |
| `COPILOT_CLAUDE_PROXY_KEY` | 未設定 | `Authorization: Bearer ...` または `x-api-key` で受け付けるローカル API key。loopback でも設定を推奨します。 |
| `COPILOT_CLAUDE_STATE_DIR` | `~/.copilot-claude-proxy` | Copilot SDK の state directory。非公開にしてください。 |
| `COPILOT_CLAUDE_WORKDIR` | current directory | Copilot SDK session に渡す working directory。 |
| `COPILOT_CLAUDE_TIMEOUT_MS` | `600000` | 1 turn あたりの待機 timeout。 |
| `COPILOT_CLAUDE_REQUEST_LIMIT_BYTES` | `52428800` | JSON request body の最大サイズ。 |
| `COPILOT_CLAUDE_LOG_LEVEL` | `error` | Copilot SDK の log level。詳細ログは prompt 内容を含む可能性があります。 |
| `COPILOT_CLAUDE_CONFIG` | `./copilot-claude.config.json` が存在する場合 | 任意の model config JSON path。`copilot-claude.config.example.json` を template として使えます。 |
| `COPILOT_DEFAULT_MODEL` | 利用可能な Sonnet、GPT、または先頭 model | default Copilot model ID。 |
| `COPILOT_MODEL_MAP` | `{}` | incoming model 名を Copilot model ID に変換する JSON object。config file の `modelMap` より優先されます。 |
| `COPILOT_SONNET_MODEL` | auto | Sonnet alias 用 Copilot model ID。 |
| `COPILOT_OPUS_MODEL` | auto | Opus alias 用 Copilot model ID。 |
| `COPILOT_HAIKU_MODEL` | auto | Haiku alias 用 Copilot model ID。 |

## セキュリティメモ

- この proxy はローカル利用を前提にしています。インターネットへ直接公開しないでください。
- 日常利用でも `COPILOT_CLAUDE_PROXY_KEY` を設定してください。`COPILOT_CLAUDE_HOST` が loopback 以外の場合、この key は自動的に必須になります。
- 利用環境上 loopback 以外へ bind する必要がある場合は、TLS、ネットワーク allowlist、rate limit、request log policy、運用監視を用意してください。
- prompt、response、tool input、tool result は SDK 経由で GitHub Copilot に渡る可能性があります。利用前にデータ取り扱い要件を確認してください。
- `COPILOT_CLAUDE_STATE_DIR` は非公開にしてください。repository 内に置く場合は、その path を `.gitignore` に追加してください。
- `auth` script は OS credential store を優先します。`~/.copilot-claude-proxy/config.json` に token が含まれる場合は、削除してから再認証してください。
- token-based authentication を使う場合は、`COPILOT_GITHUB_TOKEN`、`GH_TOKEN`、`GITHUB_TOKEN` を secret として扱ってください。
- prompt に機密情報が含まれる可能性がある環境では、`debug` や `all` log level を避けてください。
- この proxy は Copilot SDK の permission request を拒否し、SDK session の built-in tool と MCP tool を無効化します。Anthropic request に含まれる tool だけを宣言しますが、tool input/output は常に untrusted data として扱ってください。
- 変更を公開する前に、下の検証コマンドを実行してください。

## 検証

この repository は生成AIの支援を受けて作成されているため、checked-in されたコードやドキュメントを独立監査済みのものとして扱わないでください。利用または変更の公開前に、少なくとも次を実行してください。

```powershell
npm run build
npm audit
```

Claude Code との local end-to-end smoke test を行う場合は、proxy を起動したうえで短い non-interactive prompt を実行します。

```powershell
$env:ANTHROPIC_BASE_URL = "http://127.0.0.1:4141"
$env:ANTHROPIC_AUTH_TOKEN = "replace-with-a-local-secret"
$env:CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY = "1"
claude -p "Reply with exactly proxy-ok and no other text." --model sonnet --output-format text --no-session-persistence
```

ripgrep による任意のローカル secret pattern scan:

```powershell
rg -n "ghp_|github_pat_|sk-[A-Za-z0-9]|AKIA[0-9A-Z]{16}|BEGIN .*PRIVATE KEY|xox[baprs]-|AIza" . --glob "!node_modules" --glob "!dist"
```

## 制限事項

- これは compatibility gateway であり、Anthropic API の完全な実装ではありません。
- token count は render 済み text からの概算であり、Anthropic tokenizer は使っていません。
- image block は media placeholder の text として扱います。image data を native multimodal input として転送しません。
- 利用可能な model は、認証済み Copilot account と SDK に依存します。
- この service 自体は TLS、永続的な audit log、rate limit、multi-user isolation を提供しません。
- tool call の継続性は Claude Code session header に依存します。汎用 client が複数 turn の tool call を使う場合は、安定した session header を送ってください。

## 開発

```powershell
npm run dev
npm run build
npm start
```

project は意図的に小さく保っています。

- `src/server.ts`: HTTP server、request 変換、model mapping、streaming response、tool-call bridge。
- `tsconfig.json`: TypeScript を `dist/` に build します。
- `package-lock.json`: 再現性のある install のため dependency version を固定します。

## 公開前チェックリスト

- 別の GitHub owner や organization で公開する場合は、`package.json` の `repository`、`bugs`、`homepage` を確認して差し替えてください。
- npm package として公開しない場合は `private: true` を維持してください。
- `npm ci`、`npm run build`、`npm audit` を実行する CI を追加してください。
- 脆弱性報告の受付方針が変わる場合は、`SECURITY.md` を更新してください。

## ライセンス

MIT。詳細は [LICENSE](LICENSE) を参照してください。