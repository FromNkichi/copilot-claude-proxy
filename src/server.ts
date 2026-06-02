import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  CopilotClient,
  type CopilotSession,
  type ModelInfo,
  type SessionEvent,
  type Tool,
  type ToolResultObject,
} from "@github/copilot-sdk";

type AnthropicTextBlock = {
  type: "text";
  text: string;
};

type AnthropicToolUseBlock = {
  type: "tool_use";
  id: string;
  name: string;
  input: unknown;
};

type AnthropicToolResultBlock = {
  type: "tool_result";
  tool_use_id: string;
  content?: AnthropicContent;
  is_error?: boolean;
};

type AnthropicImageBlock = {
  type: "image";
  source?: {
    type?: string;
    media_type?: string;
    data?: string;
  };
};

type AnthropicUnknownBlock = {
  type: string;
  [key: string]: unknown;
};

type AnthropicContentBlock =
  | AnthropicTextBlock
  | AnthropicToolUseBlock
  | AnthropicToolResultBlock
  | AnthropicImageBlock
  | AnthropicUnknownBlock;

type AnthropicContent = string | AnthropicContentBlock[];

type AnthropicMessage = {
  role: string;
  content: AnthropicContent;
};

type AnthropicTool = {
  name: string;
  description?: string;
  input_schema?: Record<string, unknown>;
};

type AnthropicMessagesRequest = {
  model?: string;
  max_tokens?: number;
  messages?: AnthropicMessage[];
  system?: AnthropicContent;
  tools?: AnthropicTool[];
  tool_choice?: unknown;
  stream?: boolean;
  temperature?: number;
  stop_sequences?: string[];
};

type Usage = {
  inputTokens?: number;
  outputTokens?: number;
};

type FamilyModelConfig = {
  sonnet?: string;
  opus?: string;
  haiku?: string;
};

type ModelConfig = {
  defaultModel?: string;
  modelMap: Record<string, string>;
  familyModels: FamilyModelConfig;
};

type PendingTool = {
  requestId: string;
  toolCallId: string;
  toolName: string;
  arguments: unknown;
};

type ActiveTurn = {
  key: string;
  session: CopilotSession;
  model: string;
  pendingTools: Map<string, PendingTool>;
  cleanupTimer?: NodeJS.Timeout;
};

type WaitOutcome =
  | {
      kind: "final";
      text: string;
      usage: Usage;
    }
  | {
      kind: "tool_use";
      text: string;
      tools: PendingTool[];
      usage: Usage;
    };

type StreamState = {
  messageId: string;
  model: string;
  nextIndex: number;
  textBlockOpen: boolean;
  sentTextLength: number;
  wroteAnyText: boolean;
};

const DEFAULT_PORT = 4141;
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_REQUEST_BYTES = 50 * 1024 * 1024;
const TOOL_SETTLE_MS = 75;
const ACTIVE_TURN_TTL_MS = 10 * 60 * 1000;
const SYNTHETIC_MODEL_PREFIX = "claude-copilot-";

const host = process.env.COPILOT_CLAUDE_HOST ?? DEFAULT_HOST;
const port = readInteger(process.env.COPILOT_CLAUDE_PORT ?? process.env.PORT, DEFAULT_PORT);
const requestTimeoutMs = readInteger(process.env.COPILOT_CLAUDE_TIMEOUT_MS, DEFAULT_TIMEOUT_MS);
const requestBodyLimitBytes = readInteger(
  process.env.COPILOT_CLAUDE_REQUEST_LIMIT_BYTES,
  DEFAULT_REQUEST_BYTES,
);
const proxyKey = process.env.COPILOT_CLAUDE_PROXY_KEY;
const stateDirectory = resolve(
  process.env.COPILOT_CLAUDE_STATE_DIR ?? join(homedir(), ".copilot-claude-proxy"),
);
const workingDirectory = resolve(process.env.COPILOT_CLAUDE_WORKDIR ?? process.cwd());
const modelConfigPath = resolve(process.env.COPILOT_CLAUDE_CONFIG ?? join(process.cwd(), "copilot-claude.config.json"));
const modelConfig = readModelConfig(modelConfigPath, process.env.COPILOT_CLAUDE_CONFIG != null);
const modelMap = {
  ...modelConfig.modelMap,
  ...readModelMap(process.env.COPILOT_MODEL_MAP),
};

let client: CopilotClient | undefined;
let availableModels: ModelInfo[] = [];
let availableModelIds = new Set<string>();
const activeTurns = new Map<string, ActiveTurn>();

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  printHelp();
  process.exit(0);
}

async function main(): Promise<void> {
  if (!isLoopbackHost(host) && !proxyKey) {
    throw new Error("COPILOT_CLAUDE_PROXY_KEY is required when binding outside loopback.");
  }

  await mkdir(stateDirectory, { recursive: true });

  const runtimeEnvironment = { ...process.env };
  delete runtimeEnvironment.COPILOT_DISABLE_KEYTAR;

  client = new CopilotClient({
    mode: "copilot-cli",
    baseDirectory: stateDirectory,
    workingDirectory,
    env: runtimeEnvironment,
    logLevel: (process.env.COPILOT_CLAUDE_LOG_LEVEL as "none" | "error" | "warning" | "info" | "debug" | "all" | undefined) ?? "error",
  });

  await client.start();
  try {
    availableModels = await client.listModels();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`GitHub Copilot SDK authentication or model discovery failed: ${message}\n\n${authenticationStartupHint()}`);
  }
  availableModelIds = new Set(availableModels.map((model) => model.id));

  const server = createServer((request, response) => {
    void route(request, response);
  });

  server.listen(port, host, () => {
    console.log(`copilot-claude-proxy listening on http://${host}:${port}`);
    console.log(`state directory: ${stateDirectory}`);
    console.log(`models: ${availableModels.map((model) => model.id).join(", ") || "(none)"}`);
  });

  const shutdown = async (): Promise<void> => {
    server.close();
    for (const active of activeTurns.values()) {
      clearActiveTurn(active);
      await active.session.disconnect().catch(() => undefined);
    }
    activeTurns.clear();
    await client?.stop().catch(() => undefined);
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

async function route(request: IncomingMessage, response: ServerResponse): Promise<void> {
  try {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? `${host}:${port}`}`);
    if (!isAuthorized(request)) {
      sendJson(response, 401, anthropicError("authentication_error", "Invalid proxy API key."));
      return;
    }

    if (request.method === "GET" && url.pathname === "/health") {
      sendJson(response, 200, {
        ok: true,
        models: availableModels.length,
        active_turns: activeTurns.size,
      });
      return;
    }

    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/v1")) {
      sendJson(response, 200, {
        name: "copilot-claude-proxy",
        endpoints: ["/v1/messages", "/v1/messages/count_tokens", "/v1/models", "/health"],
      });
      return;
    }

    if (request.method === "GET" && url.pathname === "/v1/models") {
      sendJson(response, 200, modelListResponse());
      return;
    }

    if (request.method === "POST" && url.pathname === "/v1/messages/count_tokens") {
      const body = await readJson(request);
      const messagesRequest = normalizeMessagesRequest(asMessagesRequest(body));
      sendJson(response, 200, { input_tokens: estimateInputTokens(messagesRequest) });
      return;
    }

    if (request.method === "POST" && url.pathname === "/v1/messages") {
      const body = await readJson(request);
      await handleMessages(request, response, normalizeMessagesRequest(asMessagesRequest(body)));
      return;
    }

    sendJson(response, 404, anthropicError("not_found_error", `No route for ${request.method} ${url.pathname}.`));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = message.startsWith("Invalid request:") ? 400 : 500;
    sendJson(response, status, anthropicError(status === 400 ? "invalid_request_error" : "api_error", message));
  }
}

async function handleMessages(
  request: IncomingMessage,
  response: ServerResponse,
  body: AnthropicMessagesRequest,
): Promise<void> {
  validateMessagesRequest(body);

  const conversationKey = conversationKeyFromHeaders(request);
  const toolResults = extractToolResults(body.messages ?? []);
  const active = activeTurns.get(conversationKey);
  const model = resolveModel(body.model);

  if (body.stream) {
    await handleStreamingMessages(request, response, body, model, conversationKey, active, toolResults);
    return;
  }

  const outcome = await runMessagesTurn(request, body, model, conversationKey, active, toolResults);
  const responseBody = anthropicMessageResponse(model, outcome);
  sendJson(response, 200, responseBody);
}

async function handleStreamingMessages(
  request: IncomingMessage,
  response: ServerResponse,
  body: AnthropicMessagesRequest,
  model: string,
  conversationKey: string,
  active: ActiveTurn | undefined,
  toolResults: AnthropicToolResultBlock[],
): Promise<void> {
  const stream = startAnthropicStream(response, model);
  try {
    const outcome = await runMessagesTurn(request, body, model, conversationKey, active, toolResults, (delta) => {
      writeTextDelta(response, stream, delta);
    });

    finishAnthropicStream(response, stream, outcome);
  } catch (error) {
    writeSse(response, "error", anthropicError("api_error", error instanceof Error ? error.message : String(error)));
    response.end();
  }
}

async function runMessagesTurn(
  request: IncomingMessage,
  body: AnthropicMessagesRequest,
  model: string,
  conversationKey: string,
  active: ActiveTurn | undefined,
  toolResults: AnthropicToolResultBlock[],
  onDelta?: (delta: string) => void,
): Promise<WaitOutcome> {
  if (active) {
    clearActiveTurn(active);

    if (toolResults.length === 0) {
      throw new Error("Invalid request: this Claude Code session has pending tool calls, but no tool_result blocks were provided.");
    }

    const outcome = await waitForOutcome(active, onDelta, async () => {
      for (const result of toolResults) {
        const pending = active.pendingTools.get(result.tool_use_id);
        if (!pending) {
          throw new Error(`Invalid request: no pending Copilot SDK tool call for tool_use_id '${result.tool_use_id}'.`);
        }
        active.pendingTools.delete(result.tool_use_id);
        await active.session.rpc.tools.handlePendingToolCall(toolResultToRpcPayload(pending.requestId, result));
      }
    });

    if (outcome.kind === "final") {
      activeTurns.delete(active.key);
      await active.session.disconnect().catch(() => undefined);
    } else {
      storePendingTurn(active, outcome.tools);
    }

    return outcome;
  }

  if (toolResults.length > 0) {
    throw new Error("Invalid request: received tool_result blocks, but no pending Copilot SDK turn exists for this Claude Code session.");
  }

  const sdkTools = toSdkTools(body.tools ?? []);
  const session = await getClient().createSession({
    model,
    streaming: true,
    workingDirectory,
    tools: sdkTools,
    availableTools: sdkTools.length > 0 ? sdkTools.map((tool) => `custom:${tool.name}`) : [],
    excludedTools: ["builtin:*", "mcp:*"],
    enableSessionTelemetry: false,
    enableConfigDiscovery: false,
    skipCustomInstructions: true,
    customAgentsLocalOnly: true,
    coauthorEnabled: false,
    manageScheduleEnabled: false,
    mcpServers: {},
    customAgents: [],
    infiniteSessions: { enabled: false },
    systemMessage: {
      mode: "replace",
      content: buildSystemPrompt(body),
    },
    onPermissionRequest: () => ({
      kind: "reject",
      feedback: "The Claude Code compatibility proxy only allows tool calls declared in the Anthropic Messages request.",
    }),
  });

  const newActive: ActiveTurn = {
    key: conversationKey,
    session,
    model,
    pendingTools: new Map(),
  };

  const prompt = buildPrompt(body);
  const requestHeaders = requestHeadersForTurn(request);
  const outcome = await waitForOutcome(newActive, onDelta, async () => {
    await session.send({
      prompt,
      requestHeaders,
    });
  });

  if (outcome.kind === "final") {
    await session.disconnect().catch(() => undefined);
  } else {
    activeTurns.set(conversationKey, newActive);
    storePendingTurn(newActive, outcome.tools);
  }

  return outcome;
}

async function waitForOutcome(
  active: ActiveTurn,
  onDelta: ((delta: string) => void) | undefined,
  start: () => Promise<void>,
): Promise<WaitOutcome> {
  let settled = false;
  let accumulated = "";
  let finalText = "";
  const usage: Usage = {};
  const tools: PendingTool[] = [];
  const unsubscribers: Array<() => void> = [];
  let toolSettleTimer: NodeJS.Timeout | undefined;
  let timeoutTimer: NodeJS.Timeout | undefined;

  return await new Promise<WaitOutcome>((resolveOutcome, rejectOutcome) => {
    const cleanup = (): void => {
      if (toolSettleTimer) {
        clearTimeout(toolSettleTimer);
      }
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
      }
      for (const unsubscribe of unsubscribers) {
        unsubscribe();
      }
    };

    const resolveOnce = (outcome: WaitOutcome): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolveOutcome(outcome);
    };

    const rejectOnce = (error: unknown): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      rejectOutcome(error);
    };

    unsubscribers.push(
      active.session.on("assistant.message_delta", (event) => {
        accumulated += event.data.deltaContent;
        onDelta?.(event.data.deltaContent);
      }),
      active.session.on("assistant.message", (event) => {
        finalText = event.data.content;
      }),
      active.session.on("assistant.usage", (event) => {
        usage.inputTokens = event.data.inputTokens ?? usage.inputTokens;
        usage.outputTokens = event.data.outputTokens ?? usage.outputTokens;
      }),
      active.session.on("external_tool.requested", (event) => {
        tools.push({
          requestId: event.data.requestId,
          toolCallId: event.data.toolCallId,
          toolName: event.data.toolName,
          arguments: event.data.arguments ?? {},
        });
        if (toolSettleTimer) {
          clearTimeout(toolSettleTimer);
        }
        toolSettleTimer = setTimeout(() => {
          resolveOnce({
            kind: "tool_use",
            text: accumulated,
            tools: [...tools],
            usage,
          });
        }, TOOL_SETTLE_MS);
      }),
      active.session.on("session.idle", () => {
        resolveOnce({
          kind: "final",
          text: finalText || accumulated,
          usage,
        });
      }),
      active.session.on("session.error", (event) => {
        rejectOnce(new Error(event.data.message));
      }),
      active.session.on("model.call_failure", (event) => {
        const message = event.data.errorMessage ?? "Copilot SDK model call failed.";
        rejectOnce(new Error(message));
      }),
    );

    timeoutTimer = setTimeout(() => {
      rejectOnce(new Error(`Timed out after ${requestTimeoutMs}ms waiting for Copilot SDK response.`));
    }, requestTimeoutMs);

    start().catch(rejectOnce);
  });
}

function storePendingTurn(active: ActiveTurn, tools: PendingTool[]): void {
  for (const tool of tools) {
    active.pendingTools.set(tool.toolCallId, tool);
  }
  active.cleanupTimer = setTimeout(() => {
    activeTurns.delete(active.key);
    void active.session.disconnect().catch(() => undefined);
  }, ACTIVE_TURN_TTL_MS);
}

function clearActiveTurn(active: ActiveTurn): void {
  if (active.cleanupTimer) {
    clearTimeout(active.cleanupTimer);
    active.cleanupTimer = undefined;
  }
}

function toSdkTools(tools: AnthropicTool[]): Tool[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.input_schema ?? {
      type: "object",
      properties: {},
    },
  }));
}

function buildSystemPrompt(request: AnthropicMessagesRequest): string {
  const parts = [
    "You are the model backend for Claude Code through an Anthropic Messages-compatible local gateway.",
    "Follow the user's conversation exactly. When tools are available and needed, call the declared tool instead of describing the call.",
    "Do not mention this gateway, GitHub Copilot SDK, or implementation details unless the user explicitly asks.",
  ];

  const system = renderContent(request.system);
  if (system) {
    parts.push("\n<upstream_system_prompt>", system, "</upstream_system_prompt>");
  }

  if (request.tool_choice) {
    parts.push("\n<anthropic_tool_choice>", safeJson(request.tool_choice), "</anthropic_tool_choice>");
  }

  if (request.max_tokens) {
    parts.push(`\nTarget a response no longer than approximately ${request.max_tokens} output tokens.`);
  }

  return parts.join("\n");
}

function buildPrompt(request: AnthropicMessagesRequest): string {
  const lines = [
    "Continue this Anthropic Messages conversation and produce the next assistant turn.",
    "Conversation history:",
  ];

  for (const message of request.messages ?? []) {
    if (!isConversationRole(message.role)) {
      continue;
    }
    lines.push(`<message role="${message.role}">`);
    lines.push(renderContent(message.content) || "(empty)");
    lines.push("</message>");
  }

  return lines.join("\n");
}

function renderContent(content: AnthropicContent | undefined): string {
  if (content == null) {
    return "";
  }
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return safeJson(content);
  }

  return content.map(renderBlock).filter(Boolean).join("\n");
}

function renderBlock(block: AnthropicContentBlock): string {
  const record = block as Record<string, unknown>;
  switch (block.type) {
    case "text":
      return typeof record.text === "string" ? record.text : "";
    case "tool_use":
      return `<tool_use id="${escapeAttribute(String(record.id ?? ""))}" name="${escapeAttribute(String(record.name ?? ""))}">${safeJson(record.input)}</tool_use>`;
    case "tool_result":
      return `<tool_result tool_use_id="${escapeAttribute(String(record.tool_use_id ?? ""))}" is_error="${record.is_error === true}">${renderContent(record.content as AnthropicContent | undefined)}</tool_result>`;
    case "image":
      return `[image: ${imageMediaType(record.source) ?? "unknown media type"}]`;
    default:
      return `<${block.type}>${safeJson(block)}</${block.type}>`;
  }
}

function extractToolResults(messages: AnthropicMessage[]): AnthropicToolResultBlock[] {
  const results: AnthropicToolResultBlock[] = [];
  for (const message of messages) {
    if (!Array.isArray(message.content)) {
      continue;
    }
    for (const block of message.content) {
      if (block.type === "tool_result") {
        results.push(block as AnthropicToolResultBlock);
      }
    }
  }
  return results;
}

function imageMediaType(source: unknown): string | undefined {
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    return undefined;
  }
  const mediaType = (source as Record<string, unknown>).media_type;
  return typeof mediaType === "string" ? mediaType : undefined;
}

function toolResultToRpcPayload(
  requestId: string,
  result: AnthropicToolResultBlock,
): { requestId: string; result: string | ToolResultObject } | { requestId: string; error: string } {
  const text = renderContent(result.content);
  if (result.is_error) {
    return {
      requestId,
      error: text || "Tool execution failed.",
    };
  }

  return {
    requestId,
    result: text,
  };
}

function anthropicMessageResponse(model: string, outcome: WaitOutcome): Record<string, unknown> {
  const content: Array<AnthropicTextBlock | AnthropicToolUseBlock> = [];
  if (outcome.text.trim().length > 0) {
    content.push({ type: "text", text: outcome.text });
  }
  if (outcome.kind === "tool_use") {
    for (const tool of outcome.tools) {
      content.push({
        type: "tool_use",
        id: tool.toolCallId,
        name: tool.toolName,
        input: tool.arguments ?? {},
      });
    }
  }

  return {
    id: `msg_${randomUUID().replace(/-/g, "")}`,
    type: "message",
    role: "assistant",
    model,
    content,
    stop_reason: outcome.kind === "tool_use" ? "tool_use" : "end_turn",
    stop_sequence: null,
    usage: usageResponse(outcome.usage),
  };
}

function startAnthropicStream(response: ServerResponse, model: string): StreamState {
  response.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });

  const messageId = `msg_${randomUUID().replace(/-/g, "")}`;
  writeSse(response, "message_start", {
    type: "message_start",
    message: {
      id: messageId,
      type: "message",
      role: "assistant",
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 0 },
    },
  });

  return {
    messageId,
    model,
    nextIndex: 0,
    textBlockOpen: false,
    sentTextLength: 0,
    wroteAnyText: false,
  };
}

function writeTextDelta(response: ServerResponse, stream: StreamState, delta: string): void {
  if (delta.length === 0) {
    return;
  }
  if (!stream.textBlockOpen) {
    writeSse(response, "content_block_start", {
      type: "content_block_start",
      index: stream.nextIndex,
      content_block: { type: "text", text: "" },
    });
    stream.textBlockOpen = true;
  }

  writeSse(response, "content_block_delta", {
    type: "content_block_delta",
    index: stream.nextIndex,
    delta: { type: "text_delta", text: delta },
  });
  stream.sentTextLength += delta.length;
  stream.wroteAnyText = true;
}

function finishAnthropicStream(response: ServerResponse, stream: StreamState, outcome: WaitOutcome): void {
  const remaining = outcome.text.slice(stream.sentTextLength);
  if (!stream.wroteAnyText && remaining.length > 0) {
    writeTextDelta(response, stream, remaining);
  }

  if (stream.textBlockOpen) {
    writeSse(response, "content_block_stop", {
      type: "content_block_stop",
      index: stream.nextIndex,
    });
    stream.nextIndex += 1;
    stream.textBlockOpen = false;
  }

  if (outcome.kind === "tool_use") {
    for (const tool of outcome.tools) {
      const index = stream.nextIndex;
      writeSse(response, "content_block_start", {
        type: "content_block_start",
        index,
        content_block: {
          type: "tool_use",
          id: tool.toolCallId,
          name: tool.toolName,
          input: {},
        },
      });
      writeSse(response, "content_block_delta", {
        type: "content_block_delta",
        index,
        delta: {
          type: "input_json_delta",
          partial_json: safeJson(tool.arguments ?? {}),
        },
      });
      writeSse(response, "content_block_stop", {
        type: "content_block_stop",
        index,
      });
      stream.nextIndex += 1;
    }
  }

  writeSse(response, "message_delta", {
    type: "message_delta",
    delta: {
      stop_reason: outcome.kind === "tool_use" ? "tool_use" : "end_turn",
      stop_sequence: null,
    },
    usage: {
      output_tokens: outcome.usage.outputTokens ?? estimateTokens(outcome.text),
    },
  });
  writeSse(response, "message_stop", { type: "message_stop" });
  response.end();
}

function writeSse(response: ServerResponse, event: string, data: unknown): void {
  response.write(`event: ${event}\n`);
  response.write(`data: ${safeJson(data)}\n\n`);
}

function modelListResponse(): Record<string, unknown> {
  const data = availableModels.map((model) => {
    const id = discoverableModelId(model.id);
    return {
      type: "model",
      id,
      display_name: model.id === id ? model.name : `GitHub Copilot: ${model.name}`,
      created_at: "2026-01-01T00:00:00Z",
    };
  });

  return {
    data,
    has_more: false,
    first_id: data[0]?.id ?? null,
    last_id: data[data.length - 1]?.id ?? null,
  };
}

function discoverableModelId(modelId: string): string {
  if (modelId.startsWith("claude") || modelId.startsWith("anthropic")) {
    return modelId;
  }
  return `${SYNTHETIC_MODEL_PREFIX}${modelId}`;
}

function resolveModel(requestModel: string | undefined): string {
  const requested = requestModel?.trim();
  const defaultModel = resolveDefaultModel();
  if (!requested || requested === "default") {
    return defaultModel;
  }

  if (requested.startsWith(SYNTHETIC_MODEL_PREFIX)) {
    const stripped = requested.slice(SYNTHETIC_MODEL_PREFIX.length);
    if (availableModelIds.has(stripped)) {
      return stripped;
    }
  }

  const explicit = modelMap[requested];
  if (explicit) {
    return explicit;
  }

  if (availableModelIds.has(requested)) {
    return requested;
  }

  const lower = requested.toLowerCase();
  if (lower === "sonnet" || lower.includes("sonnet")) {
    return resolveFamilyModel("COPILOT_SONNET_MODEL", "sonnet", defaultModel);
  }
  if (lower === "opus" || lower.includes("opus")) {
    return resolveFamilyModel("COPILOT_OPUS_MODEL", "opus", defaultModel);
  }
  if (lower === "haiku" || lower.includes("haiku")) {
    return resolveFamilyModel("COPILOT_HAIKU_MODEL", "haiku", defaultModel);
  }

  return defaultModel;
}

function resolveDefaultModel(): string {
  const configured = firstConfiguredModel(process.env.COPILOT_DEFAULT_MODEL, modelConfig.defaultModel);
  if (configured && availableModelIds.has(configured)) {
    return configured;
  }

  const sonnet = availableModels.find((model) => model.id.toLowerCase().includes("sonnet"));
  if (sonnet) {
    return sonnet.id;
  }

  const gpt = availableModels.find((model) => model.id.toLowerCase().startsWith("gpt-"));
  if (gpt) {
    return gpt.id;
  }

  const first = availableModels[0]?.id;
  if (!first) {
    throw new Error("No GitHub Copilot models are available for this account.");
  }
  return first;
}

function resolveFamilyModel(envName: string, family: string, fallback: string): string {
  const configured = firstConfiguredModel(
    process.env[envName],
    modelConfig.familyModels[family as keyof FamilyModelConfig],
  );
  if (configured && availableModelIds.has(configured)) {
    return configured;
  }
  return availableModels.find((model) => model.id.toLowerCase().includes(family))?.id ?? fallback;
}

function firstConfiguredModel(...candidates: Array<string | undefined>): string | undefined {
  return candidates.find((candidate) => candidate != null && candidate.trim().length > 0);
}

function requestHeadersForTurn(request: IncomingMessage): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const name of [
    "x-claude-code-session-id",
    "x-claude-code-agent-id",
    "x-claude-code-parent-agent-id",
  ]) {
    const value = request.headers[name];
    if (typeof value === "string") {
      headers[name] = value;
    }
  }
  return headers;
}

function conversationKeyFromHeaders(request: IncomingMessage): string {
  const sessionId = firstHeader(request, "x-claude-code-session-id") ?? "no-session";
  const parentAgentId = firstHeader(request, "x-claude-code-parent-agent-id") ?? "root";
  const agentId = firstHeader(request, "x-claude-code-agent-id") ?? "main";
  return `${sessionId}:${parentAgentId}:${agentId}`;
}

function validateMessagesRequest(body: AnthropicMessagesRequest): void {
  if (!Array.isArray(body.messages)) {
    throw new Error("Invalid request: 'messages' must be an array.");
  }
  if (body.messages.some((message) => !isConversationRole(message.role))) {
    throw new Error("Invalid request: every message must have role 'user' or 'assistant'.");
  }
}

function normalizeMessagesRequest(body: AnthropicMessagesRequest): AnthropicMessagesRequest {
  if (!Array.isArray(body.messages)) {
    throw new Error("Invalid request: 'messages' must be an array.");
  }

  const messages: AnthropicMessage[] = [];
  const systemParts: string[] = [];

  for (const message of body.messages) {
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      throw new Error("Invalid request: every message must be an object.");
    }

    const role = typeof message.role === "string" ? message.role : "";
    if (isConversationRole(role)) {
      messages.push({ ...message, role });
      continue;
    }

    const rendered = renderContent(message.content);
    if (!rendered) {
      continue;
    }

    if (role === "system" || role === "developer") {
      systemParts.push(`<message role="${escapeAttribute(role)}">`, rendered, "</message>");
      continue;
    }

    messages.push({
      ...message,
      role: "user",
      content: [
        {
          type: "text",
          text: `<message role="${escapeAttribute(role || "unknown")}">\n${rendered}\n</message>`,
        },
      ],
    });
  }

  return {
    ...body,
    system: appendSystemContent(body.system, systemParts.join("\n")),
    messages,
  };
}

function appendSystemContent(system: AnthropicContent | undefined, extra: string): AnthropicContent | undefined {
  if (!extra) {
    return system;
  }
  const rendered = renderContent(system);
  return rendered ? `${rendered}\n\n${extra}` : extra;
}

function isConversationRole(role: string): role is "user" | "assistant" {
  return role === "user" || role === "assistant";
}

function asMessagesRequest(body: unknown): AnthropicMessagesRequest {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("Invalid request: JSON body must be an object.");
  }
  return body as AnthropicMessagesRequest;
}

function usageResponse(usage: Usage): Record<string, number> {
  return {
    input_tokens: usage.inputTokens ?? 0,
    output_tokens: usage.outputTokens ?? 0,
  };
}

function estimateInputTokens(request: AnthropicMessagesRequest): number {
  const rendered = [
    renderContent(request.system),
    ...(request.messages ?? []).map((message) => `${message.role}: ${renderContent(message.content)}`),
    safeJson(request.tools ?? []),
  ].join("\n");
  return estimateTokens(rendered);
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function isAuthorized(request: IncomingMessage): boolean {
  if (!proxyKey) {
    return true;
  }

  const xApiKey = firstHeader(request, "x-api-key");
  if (xApiKey === proxyKey) {
    return true;
  }

  const authorization = firstHeader(request, "authorization");
  return authorization === `Bearer ${proxyKey}`;
}

function firstHeader(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name];
  if (Array.isArray(value)) {
    return value[0];
  }
  return value;
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  let totalBytes = 0;
  const chunks: Buffer[] = [];

  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buffer.byteLength;
    if (totalBytes > requestBodyLimitBytes) {
      throw new Error(`Invalid request: request body exceeds ${requestBodyLimitBytes} bytes.`);
    }
    chunks.push(buffer);
  }

  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw.trim()) {
    return {};
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid request: malformed JSON body: ${message}`);
  }
}

function sendJson(response: ServerResponse, statusCode: number, body: unknown): void {
  if (response.headersSent) {
    return;
  }
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
  });
  response.end(`${safeJson(body)}\n`);
}

function anthropicError(type: string, message: string): Record<string, unknown> {
  return {
    type: "error",
    error: {
      type,
      message,
    },
  };
}

function readInteger(value: string | undefined, fallback: number): number {
  if (!value) {
    return fallback;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function readModelMap(value: string | undefined): Record<string, string> {
  if (!value) {
    return {};
  }
  const parsed = JSON.parse(value) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("COPILOT_MODEL_MAP must be a JSON object.");
  }
  const result: Record<string, string> = {};
  for (const [key, mappedModel] of Object.entries(parsed)) {
    if (typeof mappedModel !== "string") {
      throw new Error("COPILOT_MODEL_MAP values must be strings.");
    }
    result[key] = mappedModel;
  }
  return result;
}

function readModelConfig(path: string, required: boolean): ModelConfig {
  if (!existsSync(path)) {
    if (required) {
      throw new Error(`COPILOT_CLAUDE_CONFIG file does not exist: ${path}`);
    }
    return emptyModelConfig();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`COPILOT_CLAUDE_CONFIG must be valid JSON: ${message}`);
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("COPILOT_CLAUDE_CONFIG must be a JSON object.");
  }

  const record = parsed as Record<string, unknown>;
  return {
    defaultModel: optionalString(record.defaultModel, "defaultModel"),
    modelMap: readStringMap(record.modelMap, "modelMap"),
    familyModels: readFamilyModelConfig(record.familyModels),
  };
}

function emptyModelConfig(): ModelConfig {
  return {
    modelMap: {},
    familyModels: {},
  };
}

function readFamilyModelConfig(value: unknown): FamilyModelConfig {
  if (value == null) {
    return {};
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error("COPILOT_CLAUDE_CONFIG familyModels must be a JSON object.");
  }
  const record = value as Record<string, unknown>;
  return {
    sonnet: optionalString(record.sonnet, "familyModels.sonnet"),
    opus: optionalString(record.opus, "familyModels.opus"),
    haiku: optionalString(record.haiku, "familyModels.haiku"),
  };
}

function readStringMap(value: unknown, fieldName: string): Record<string, string> {
  if (value == null) {
    return {};
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`COPILOT_CLAUDE_CONFIG ${fieldName} must be a JSON object.`);
  }
  const result: Record<string, string> = {};
  for (const [key, mappedModel] of Object.entries(value)) {
    if (typeof mappedModel !== "string") {
      throw new Error(`COPILOT_CLAUDE_CONFIG ${fieldName} values must be strings.`);
    }
    result[key] = mappedModel;
  }
  return result;
}

function optionalString(value: unknown, fieldName: string): string | undefined {
  if (value == null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new Error(`COPILOT_CLAUDE_CONFIG ${fieldName} must be a string.`);
  }
  return value;
}

function isLoopbackHost(value: string): boolean {
  return value === "127.0.0.1" || value === "localhost" || value === "::1";
}

function safeJson(value: unknown): string {
  return JSON.stringify(value);
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function getClient(): CopilotClient {
  if (!client) {
    throw new Error("Copilot SDK client has not started.");
  }
  return client;
}

function authenticationStartupHint(): string {
  return [
    "If this is an authentication error, run `npm run -s auth` in this project and complete the device-code login again.",
    `Proxy state directory: ${stateDirectory}`,
    "The auth script uses the Copilot CLI OAuth device flow. Prefer the OS credential store; do not approve plaintext token storage unless you understand the risk.",
  ].join("\n");
}

function printHelp(): void {
  console.log(`copilot-claude-proxy

Local Anthropic Messages-compatible gateway backed by the GitHub Copilot SDK.

Environment:
  COPILOT_CLAUDE_HOST              Bind host. Default: ${DEFAULT_HOST}
  COPILOT_CLAUDE_PORT              Bind port. Default: ${DEFAULT_PORT}
  COPILOT_CLAUDE_PROXY_KEY         Optional local API key. Claude Code sends it as ANTHROPIC_AUTH_TOKEN.
  COPILOT_CLAUDE_STATE_DIR         Copilot SDK state directory. Default: ~/.copilot-claude-proxy
  COPILOT_CLAUDE_WORKDIR           Working directory for SDK sessions. Default: current directory
  COPILOT_CLAUDE_CONFIG            Optional model config JSON path. Default: ./copilot-claude.config.json when present
  COPILOT_DEFAULT_MODEL            Default Copilot model id
  COPILOT_MODEL_MAP                JSON map from Claude Code model names to Copilot model ids
  COPILOT_SONNET_MODEL             Copilot model id for sonnet aliases
  COPILOT_OPUS_MODEL               Copilot model id for opus aliases
  COPILOT_HAIKU_MODEL              Copilot model id for haiku aliases
`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exit(1);
});
