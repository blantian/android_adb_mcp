#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { callContext, ExecResult, runText, stopRunner } from "./core/runner";
import { acquire, checkTarget, inventory, resolveTarget, targetArgs } from "./core/target";
import { registerDevices } from "./tools/devices";
import { AdbError, handle, textResult } from "./core/result";
import {
  AdbShellSchema,
  AdbInstallSchema,
  AdbLogcatSchema,
  AdbPullSchema,
  AdbPushSchema,
  AdbScreenshotSchema,
  AdbUidumpSchema,
  AdbActivityManagerSchema,
  AdbPackageManagerSchema
} from "./types";

// ========== Tool Descriptions ==========

/**
 * Tool description for inspect-ui
 */
const INSPECT_UI_TOOL_DESCRIPTION = 
  "Captures the complete UI hierarchy of the current screen as an XML document. " +
  "This provides structured XML data that can be parsed to identify UI elements and their properties. " +
  "Essential for UI automation, determining current app state, and identifying interactive elements. " +
  "Returns the UI structure including all elements, their IDs, text values, bounds, and clickable states. " +
  "This is significantly more useful than screenshots for AI processing and automation tasks.";

/**
 * Tool description for adb-shell
 */
const ADB_SHELL_TOOL_DESCRIPTION = 
  "Executes a shell command on a connected Android device or emulator. " +
  "Use this for running Android system commands, managing files and permissions, " + 
  "controlling device settings, or interacting with Android components. " +
  "Supports all standard shell commands available on Android (ls, pm, am, settings, etc.). " +
  "Specify a device ID to target a specific device when multiple devices are connected.";

/**
 * Tool description for adb-install
 */
const ADB_INSTALL_TOOL_DESCRIPTION = 
  "Installs an Android application (APK) on a connected device or emulator. " +
  "Use this for deploying applications, testing new builds, or updating existing apps. " +
  "Provide the local path to the APK file for installation. " +
  "Automatically handles the installation process, including replacing existing versions. " +
  "Specify a device ID when working with multiple connected devices.";

/**
 * Tool description for adb-logcat
 */
const ADB_LOGCAT_TOOL_DESCRIPTION = 
  "Retrieves Android system and application logs from a connected device. " +
  "Ideal for debugging app behavior, monitoring system events, and identifying errors. " +
  "Supports filtering by log tags or expressions to narrow down relevant information. " +
  "Results can be limited to a specific number of lines, making it useful for both brief checks and detailed analysis. " +
  "Use when troubleshooting crashes, unexpected behavior, or performance issues.";

/**
 * Tool description for adb-pull
 */
const ADB_PULL_TOOL_DESCRIPTION = 
  "Transfers a file from a connected Android device to the server. " +
  "Use this to retrieve app data files, logs, configurations, or any accessible file from the device. " +
  "The file content can be returned as base64-encoded data or as a success message. " +
  "Requires the full path to the file on the device. " +
  "Useful for data extraction, log collection, and backing up device files.";

/**
 * Tool description for adb-push
 */
const ADB_PUSH_TOOL_DESCRIPTION = 
  "Transfers a file from the server to a connected Android device. " +
  "Useful for uploading test data, configuration files, media content, or any file needed on the device. " +
  "The file must be provided as base64-encoded content. " +
  "Requires specifying the full destination path on the device where the file should be placed. " +
  "Use this when setting up test environments, restoring backups, or modifying device files.";

/**
 * Tool description for dump-image
 */
const ADB_DUMP_IMAGE_TOOL_DESCRIPTION = 
  "Captures the current screen of a connected Android device. " +
  "FOR HUMAN VIEWING ONLY: This tool provides a visual image that cannot be easily processed programmatically. " +
  "The screenshot shows exactly what appears on the device screen at the moment of capture. " +
  "The default behavior returns a success message. Use asBase64=true to get the image as base64-encoded data. " +
  "No additional parameters required beyond an optional device ID. " +
  "Use when you need to visually verify UI elements for human inspection only. " +
  "NOTE: For programmatic analysis or to identify UI elements, use inspect-ui instead.";

const ADB_ACTIVITY_MANAGER_TOOL_DESCRIPTION =
  "Executes Activity Manager (am) commands on a connected Android device. " +
  "Supports starting activities, broadcasting intents, force-stopping packages, and other 'am' subcommands. " +
  "Specify the subcommand (e.g. 'start', 'broadcast', 'force-stop') and arguments as you would in adb shell am. " +
  "Example: amCommand='start', amArgs='-a android.intent.action.VIEW -d http://www.example.com'";

const ADB_PACKAGE_MANAGER_TOOL_DESCRIPTION =
  "Executes Package Manager (pm) commands on a connected Android device. " +
  "Supports listing packages, installing/uninstalling apps, managing permissions, and other 'pm' subcommands. " +
  "Common commands include: 'list packages', 'install', 'uninstall', 'grant', 'revoke', 'clear', 'enable', 'disable'. " +
  "Example: pmCommand='list', pmArgs='packages -3' (lists third-party packages) or pmCommand='grant', pmArgs='com.example.app android.permission.CAMERA'";

function splitCommandArguments(value: string): string[] {
  const args: string[] = [];
  let current = "";
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let escapeNext = false;

  for (const char of value) {
    if (escapeNext) {
      current += char;
      escapeNext = false;
      continue;
    }

    if (char === "\\") {
      escapeNext = true;
      continue;
    }

    if (char === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote;
      continue;
    }

    if (char === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote;
      continue;
    }

    if (/\s/.test(char) && !inSingleQuote && !inDoubleQuote) {
      if (current.length > 0) {
        args.push(current);
        current = "";
      }
      continue;
    }

    current += char;
  }

  if (escapeNext) {
    current += "\\";
  }

  if (current.length > 0) {
    args.push(current);
  }

  return args;
}

const identity = { name: "ADB MCP Server", version: "1.0.1", namespace: "adb" };
const server = new McpServer(identity);

type Run = (args: string[]) => Promise<ExecResult>;
type DeviceRequest = { device?: string; timeoutMs?: number };

function deviceTool(
  args: DeviceRequest, signal: AbortSignal, action: (run: Run) => Promise<CallToolResult>,
  defaultMs = 15_000, ...resources: string[]
) {
  return handle(async () => {
    const ctx = callContext(signal, args.timeoutMs ?? defaultMs);
    const target = await resolveTarget(args.device, ctx);
    const release = acquire(target, resources);
    let first = true;
    try {
      return await action(async argv => {
        if (!first) await checkTarget(target, ctx);
        first = false;
        return runText([...targetArgs(target), ...argv], ctx);
      });
    } finally {
      release();
    }
  });
}

function nonEmpty(value: string): string {
  if (!value.trim()) throw new AdbError("INVALID_ARGUMENT", "Expected a non-empty argument");
  return value.trim();
}

async function command(run: Run, argv: string[]): Promise<CallToolResult> {
  const { stdout, stderr } = await run(argv);
  return textResult(stdout || stderr || "Command executed successfully");
}

async function withTempFile<T>(action: (file: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "adb-mcp-"));
  try {
    return await action(join(dir, "payload"));
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}

function writeKey(path: string): string {
  return "write:" + posix.normalize(path.trim());
}

async function capture(run: Run, args: string[], remote: string, keep = false): Promise<Buffer> {
  return withTempFile(async file => {
    await run(["shell", ...args, remote]);
    await run(["pull", remote, file]);
    if (!keep) await run(["shell", "rm", remote]);
    return readFile(file);
  });
}

function registerResource(name: string, uri: string, argv: string[]) {
  server.resource(name, uri, async (url, extra) => {
    let text: string;
    try {
      const ctx = callContext(extra.signal);
      text = argv[0] === "devices" ? (await inventory(ctx)).stdout : (await runText(argv, ctx)).stdout;
    } catch (error) {
      text = error instanceof AdbError ? `Error: ${error.code} - ${error.message}` : "Error: ADB_FAILED";
    }
    return {contents: [{uri: url.href, text}]};
  });
}

registerResource("adb-version", "adb://version", ["version"]);
registerResource("device-list", "adb://devices", ["devices", "-l"]);

registerDevices(server);

server.tool("inspect_ui", INSPECT_UI_TOOL_DESCRIPTION, AdbUidumpSchema.shape, (args, extra) => {
  const output = args.outputPath?.trim();
  const remote = output || "/sdcard/adb-mcp-" + randomUUID() + ".xml";
  return deviceTool(args, extra.signal, async run => {
    const xml = await capture(run, ["uiautomator", "dump"], remote, Boolean(output));
    return textResult(xml.toString(args.asBase64 ? "base64" : "utf8"));
  }, 15_000, "ui", writeKey(remote));
});

server.tool("adb_shell", ADB_SHELL_TOOL_DESCRIPTION, AdbShellSchema.shape, (args, extra) =>
  deviceTool(args, extra.signal, run => command(run, ["shell", nonEmpty(args.command)]))
);

server.tool("adb_install", ADB_INSTALL_TOOL_DESCRIPTION, AdbInstallSchema.shape, (args, extra) =>
  deviceTool(args, extra.signal, run => command(run, ["install", "-r", nonEmpty(args.apkPath)]), 120_000)
);

server.tool("adb_logcat", ADB_LOGCAT_TOOL_DESCRIPTION, AdbLogcatSchema.shape, (args, extra) =>
  deviceTool(args, extra.signal, async run => {
    const filter = args.filter ? splitCommandArguments(args.filter) : [];
    const { stdout } = await run(["logcat", "-d", ...filter]);
    const lines = args.lines || 50;
    return textResult(lines > 0 ? stdout.split(/\r?\n/).slice(-lines).join("\n") : stdout);
  })
);

server.tool("adb_pull", ADB_PULL_TOOL_DESCRIPTION, AdbPullSchema.shape, (args, extra) =>
  deviceTool(args, extra.signal, run => withTempFile(async file => {
    const { stdout } = await run(["pull", nonEmpty(args.remotePath), file]);
    return textResult(args.asBase64 ? (await readFile(file)).toString("base64") : stdout);
  }), 120_000)
);

server.tool("adb_push", ADB_PUSH_TOOL_DESCRIPTION, AdbPushSchema.shape, (args, extra) =>
  deviceTool(args, extra.signal, run => withTempFile(async file => {
    await writeFile(file, Buffer.from(args.fileBase64, "base64"));
    return command(run, ["push", file, nonEmpty(args.remotePath)]);
  }), 120_000, writeKey(args.remotePath))
);

server.tool("dump_image", ADB_DUMP_IMAGE_TOOL_DESCRIPTION, AdbScreenshotSchema.shape, (args, extra) => {
  const remote = "/sdcard/adb-mcp-" + randomUUID() + ".png";
  return deviceTool(args, extra.signal, async run => {
    const image = await capture(run, ["screencap", "-p"], remote);
    return textResult(args.asBase64 ? image.toString("base64") : "Screenshot captured successfully");
  }, 15_000, "screenshot", writeKey(remote));
});

server.tool("adb_activity_manager", ADB_ACTIVITY_MANAGER_TOOL_DESCRIPTION, AdbActivityManagerSchema.shape, (args, extra) =>
  deviceTool(args, extra.signal, run =>
    command(run, ["shell", "am", nonEmpty(args.amCommand), ...splitCommandArguments(args.amArgs ?? "")]))
);

server.tool("adb_package_manager", ADB_PACKAGE_MANAGER_TOOL_DESCRIPTION, AdbPackageManagerSchema.shape, (args, extra) =>
  deviceTool(args, extra.signal, run =>
    command(run, ["shell", "pm", nonEmpty(args.pmCommand), ...splitCommandArguments(args.pmArgs ?? "")]))
);

const logLevel = Number(process.env.LOG_LEVEL ?? 2);
let closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  // Detach the protocol before aborted requests can write to a dead pipe.
  void server.close().catch(() => { process.exitCode = 1; });
  stopRunner();
}

async function start() {
  process.stdin.once("end", shutdown);
  process.stdin.once("close", shutdown);
  process.stdout.on("error", shutdown);
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  try {
    await runText(["version"], callContext(undefined, 3000));
  } catch {
    if (!closing && logLevel >= 1) console.error("[WARN] ADB unavailable. Check ADB_PATH or PATH.");
  }
  if (closing) return;
  await server.connect(new StdioServerTransport());
  if (logLevel >= 2) console.error("[INFO] ADB MCP Server connected and ready");
}

start().catch(() => {
  console.error("[ERROR] Unable to start ADB MCP Server");
  process.exitCode = 1;
  shutdown();
});
