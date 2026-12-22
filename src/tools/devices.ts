import { setTimeout as sleep } from "node:timers/promises";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { AdbDevicesSchema, timeoutMs } from "../types";
import { Call, callContext, remaining, runText } from "../core/runner";
import { AdbError, handle, jsonResult, textResult } from "../core/result";
import {
  acquire, acquireConnection, checkTarget, DeviceRow, endpointKey, inventory,
  listDevices, resolveTarget, Target, targetArgs
} from "../core/target";

const connection = z.object({
  action: z.enum(["connect", "disconnect", "reconnect"]),
  endpoint: z.string().describe("One host:port or [IPv6]:port. No discovery or pairing."),
  timeoutMs
});

function summary(row: DeviceRow) {
  const connection = row.usb ? "usb" : row.serial.startsWith("emulator-") ? "emulator"
    : endpointKey(row.serial) ? "tcp" : "unknown";
  return {
    serial: row.serial, state: row.state, transportId: row.transportId ?? null,
    model: row.model ?? null, product: row.product ?? null, connection
  };
}

function matchEndpoint(rows: DeviceRow[], keys: Set<string>): DeviceRow | undefined {
  const matches = rows.filter(r => {
    const key = endpointKey(r.serial);
    return !r.usb && key && keys.has(key);
  });
  if (matches.length > 1) {
    throw new AdbError("DEVICE_AMBIGUOUS", "More than one serial matches the endpoint");
  }
  return matches[0];
}

async function waitForState(keys: Set<string>, online: boolean, ctx: Call) {
  for (;;) {
    const row = matchEndpoint(await listDevices(ctx), keys);
    if (online ? row?.state === "device" : !row) return row;
    if (online && row?.state === "unauthorized") {
      throw new AdbError("UNAUTHORIZED", "Authorize this host on the device");
    }
    const delay = Math.min(150, remaining(ctx));
    try {
      await sleep(delay, undefined, { signal: ctx.signal });
    } catch {
      throw new AdbError("CANCELLED", "Connection check cancelled", { remoteState: "unknown" });
    }
  }
}

// Only associate a hostname with an address explicitly reported by adb AND
// observed in the inventory. Never infer it from a newly appearing device.
const aliases = new Map<string, { key: string; transportId?: string }>();

function reportedAddress(key: string, stdout: string): string | undefined {
  const match = /^(?:already )?connected to (\S+)$/i.exec(stdout.trim());
  if (!match) return;
  const address = endpointKey(match[1]);
  if (address === key) return;
  const split = key.lastIndexOf(":");
  if (!address || !/^[a-z0-9.-]*[a-z][a-z0-9.-]*$/i.test(key.slice(0, split)) ||
      !address.endsWith(key.slice(split)) || !/^(\[|[\d.]+:)/.test(address)) {
    throw new AdbError("TARGET_CHANGED", "ADB reported an unexpected endpoint");
  }
  return address;
}

async function changeConnection(input: z.infer<typeof connection>, ctx: Call) {
  const { endpoint, action } = input;
  const key = endpointKey(endpoint);
  if (!key) throw new AdbError("INVALID_ARGUMENT", "Expected a single host:port or [IPv6]:port");
  const keys = new Set([key]);
  const releases = [acquireConnection(key)];
  function include(address: string) {
    if (keys.has(address)) return;
    releases.push(acquireConnection(address));
    keys.add(address);
  }
  let stage = "inspect";
  try {
    const alias = aliases.get(key);
    if (alias) include(alias.key);
    const previous = matchEndpoint(await listDevices(ctx), keys);
    if (alias && (!previous || endpointKey(previous.serial) !== alias.key ||
        previous.transportId !== alias.transportId)) {
      aliases.delete(key);
      if (previous) throw new AdbError("TARGET_CHANGED", "Verify the new address using adb_devices");
    }
    const previousState = previous?.state ?? "absent";
    const serial = previous?.serial ?? endpoint;
    if ((action === "connect" && previousState === "device") ||
        (action === "disconnect" && !previous)) {
      return { serial, previousState, state: previousState, changed: false };
    }
    if (previous && action !== "connect") {
      stage = "disconnect";
      await runText(["disconnect", serial], ctx);
      stage = "verify-disconnect";
      await waitForState(keys, false, ctx);
      for (const [name, saved] of aliases) {
        if (keys.has(saved.key)) aliases.delete(name);
      }
    }
    if (action === "disconnect") {
      return { serial, previousState, state: "absent", changed: true };
    }
    stage = "connect";
    const { stdout } = await runText(["connect", serial], ctx);
    if (/^(failed to|cannot |unable to)/i.test(stdout.trim())) {
      throw new AdbError("ADB_FAILED", "ADB could not connect to the specified endpoint");
    }
    stage = "verify-connect";
    const reported = reportedAddress(key, stdout);
    if (reported) include(reported);
    const row = await waitForState(keys, true, ctx);
    const actual = row && endpointKey(row.serial);
    if (!row || !actual || (reported && actual !== reported)) {
      throw new AdbError("TARGET_CHANGED", "Connection could not be associated with a unique device");
    }
    if (actual !== key) aliases.set(key, {key: actual, transportId: row.transportId});
    return {serial: row.serial, previousState, state: "device", changed: true};
  } catch (error) {
    if (error instanceof AdbError && stage !== "inspect") {
      throw new AdbError(error.code, error.message, {...error.details, stage, remoteState: "unknown"});
    }
    throw error;
  } finally {
    for (const release of releases) release();
  }
}

async function deviceInfo(target: Target, ctx: Call) {
  const warnings: string[] = [];
  async function probe(argv: string[]) {
    await checkTarget(target, ctx);
    try {
      return (await runText([...targetArgs(target), "shell", ...argv], ctx)).stdout;
    } catch (error) {
      if (!(error instanceof AdbError) || error.code !== "ADB_FAILED") throw error;
      return "";
    }
  }
  const props = await probe(["getprop"]);
  const size = await probe(["wm", "size"]);
  const density = await probe(["wm", "density"]);
  const row = await checkTarget(target, ctx);
  const values = new Map<string, string>();
  for (const match of props.matchAll(/^\[([^\]]+)\]: \[([^\r\n]*)\]$/gm)) {
    if (match[2]) values.set(match[1], match[2]);
  }
  const abi = values.get("ro.product.cpu.abilist") ?? values.get("ro.product.cpu.abi");
  const sdk = Number(values.get("ro.build.version.sdk"));
  const info = {
    ...summary(row),
    manufacturer: values.get("ro.product.manufacturer") ?? null,
    model: values.get("ro.product.model") ?? row.model ?? null,
    androidVersion: values.get("ro.build.version.release") ?? null,
    sdk: Number.isSafeInteger(sdk) && sdk > 0 ? sdk : null,
    abis: abi ? abi.split(",").map(s => s.trim()).filter(Boolean) : [],
    physicalSize: /Physical size:\s*(\d+x\d+)/i.exec(size)?.[1] ?? null,
    overrideSize: /Override size:\s*(\d+x\d+)/i.exec(size)?.[1] ?? null,
    physicalDensity: Number(/Physical density:\s*(\d+)/i.exec(density)?.[1]) || null,
    overrideDensity: Number(/Override density:\s*(\d+)/i.exec(density)?.[1]) || null,
  };
  for (const field of ["manufacturer", "model", "androidVersion", "sdk", "physicalSize", "physicalDensity"] as const) {
    if (info[field] === null) warnings.push(field + " unavailable");
  }
  if (!info.abis.length) warnings.push("abis unavailable");
  return {info, warnings};
}

export function registerDevices(server: McpServer) {
  server.tool("adb_devices", "List attached devices. Use format=json for transport IDs, models and connection types.",
    AdbDevicesSchema.shape, (args, extra) => handle(async () => {
      const start = performance.now();
      const ctx = callContext(extra.signal, args.timeoutMs);
      if (args.format === "text") return textResult((await inventory(ctx, false)).stdout);
      return jsonResult((await listDevices(ctx)).map(summary), {
        device: null, elapsedMs: Math.round(performance.now() - start)
      });
    }));

  server.tool("adb_connection", "Connect, disconnect or reconnect a specific TCP endpoint and verify the state. Never disconnect all devices.",
    connection.shape, (args, extra) => handle(async () => {
      const start = performance.now();
      const result = await changeConnection(args, callContext(extra.signal, args.timeoutMs));
      return jsonResult(result, { device: result.serial, elapsedMs: Math.round(performance.now() - start) });
    }));

  server.tool("adb_device_info", "Read device model, Android release, SDK, ABIs, screen dimensions and density.",
    { device: z.string().min(1).optional(), timeoutMs }, (args, extra) => handle(async () => {
      const start = performance.now();
      const ctx = callContext(extra.signal, args.timeoutMs);
      const target = await resolveTarget(args.device, ctx);
      const release = acquire(target);
      try {
        const {info, warnings} = await deviceInfo(target, ctx);
        return jsonResult(info, {
          device: target.serial, warnings, elapsedMs: Math.round(performance.now() - start)
        });
      } finally {
        release();
      }
    }));
}
