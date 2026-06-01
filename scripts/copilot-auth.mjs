#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(scriptDirectory, "..");
const copilotCli = join(projectRoot, "node_modules", "@github", "copilot", "npm-loader.js");

if (!existsSync(copilotCli)) {
  console.error("GitHub Copilot CLI was not found. Run `npm install` first.");
  process.exit(1);
}

const stateDirectory = resolve(
  process.env.COPILOT_CLAUDE_STATE_DIR ?? join(homedir(), ".copilot-claude-proxy"),
);
const configFile = join(stateDirectory, "config.json");
const isHelpRequest = process.argv.slice(2).some((argument) => argument === "--help" || argument === "-h");

const childEnvironment = {
  ...process.env,
  COPILOT_CLAUDE_STATE_DIR: stateDirectory,
  COPILOT_HOME: stateDirectory,
};
delete childEnvironment.COPILOT_DISABLE_KEYTAR;

const child = spawn(process.execPath, [copilotCli, "login", ...process.argv.slice(2)], {
  cwd: projectRoot,
  stdio: "inherit",
  env: childEnvironment,
});

child.on("error", (error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  if ((code ?? 1) === 0 && !isHelpRequest && configContainsPlaintextToken(configFile)) {
    console.error([
      "Copilot login appears to have stored a plaintext token in the proxy state directory.",
      `Remove the file before publishing or sharing this machine state: ${configFile}`,
      "Prefer the OS credential store or token-based authentication through COPILOT_GITHUB_TOKEN/GH_TOKEN/GITHUB_TOKEN.",
    ].join("\n"));
    process.exit(2);
  }
  process.exit(code ?? 1);
});

function configContainsPlaintextToken(path) {
  if (!existsSync(path)) {
    return false;
  }
  const content = readFileSync(path, "utf8");
  return /gh[opsu]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|access[_-]?token|auth[_-]?token|github[_-]?token/i.test(content);
}