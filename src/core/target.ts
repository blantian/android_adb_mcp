import { isIP } from "node:net";
import { Call, runText } from "./runner";
import { AdbError } from "./result";

export type DeviceRow = {
  serial: string;
  state: string;
  transportId?: string;
  model?: string;
  product?: string;
  usb?: string;
};
export type Target = { serial: string; transportId?: string; generation: number };
type Release = () => void;

let generation = 0;
let nextQuery = 0;
let lastApplied = 0;
// Track connection changes that overlap an in-flight selection, even when
// a reconnect finishes before the original devices -l process returns.
type Selection = { changes: Set<string>; firstObserved?: Map<string, Target> };
const selecting = new Set<Selection>();
let observed = new Map<string, Target>();

// Canonical spelling for locking and comparison only. Never guess a serial from a port.
export function endpointKey(value: string): string | undefined {
  if (value.length > 260 || /\s/.test(value)) return;
  const match = /^(\[[\da-fA-F:.]+\]|[a-zA-Z0-9.-]+):([1-9]\d{0,4})$/.exec(value);
  if (!match || Number(match[2]) > 65535) return;
  const host = match[1].toLowerCase();
  if (host.startsWith("[")) {
    if (isIP(host.slice(1, -1)) !== 6) return;
    const normalized = new URL("http://" + host).hostname;
    if (normalized !== "[::]") return normalized + ":" + match[2];
    return;
  }
  if (/^[0-9.]+$/.test(host)) {
    // Some TV firmware reports zero-padded octets. Keep that serial byte-for-byte.
    const parts = host.split(".");
    if (parts.length !== 4 || parts.some(p => !/^\d{1,3}$/.test(p) || Number(p) > 255)
        || parts.every(p => Number(p) === 0)) return;
  } else if (host.length > 253 || !host.split(".").every(label =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return;
  return host + ":" + match[2];
}

export function parseDevices(output: string): DeviceRow[] {
  const lines = output.trimEnd().split(/\r?\n/);
  if (lines.shift()?.trim() !== "List of devices attached") {
    throw new AdbError("ADB_FAILED", "Unrecognized ADB device list");
  }
  return lines.filter(line => line.trim()).map(line => {
    const [serial, state, ...fields] = line.trim().split(/\s+/);
    if (!serial || !state) throw new AdbError("ADB_FAILED", "Invalid device row");
    const field = (name: string) => fields.find(f => f.startsWith(name + ":"))?.slice(name.length + 1);
    const id = field("transport_id");
    if (id !== undefined && !/^\d+$/.test(id)) {
      throw new AdbError("ADB_FAILED", "Invalid transport ID");
    }
    return {
      serial, state: state === "no" && fields[0] === "permissions" ? "no permissions" : state,
      transportId: id, model: field("model"), product: field("product"), usb: field("usb")
    };
  });
}

// Remember only the current inventory. A disappearance invalidates the generation
// even when an older adb later reports the same serial without a transport ID.
export async function inventory(ctx: Call, detailed = true) {
  const query = ++nextQuery;
  const {stdout} = await runText(detailed ? ["devices", "-l"] : ["devices"], ctx);
  const rows = parseDevices(stdout);
  // A slow inventory must not undo a newer observation.
  if (query < lastApplied) return { rows, stdout };
  lastApplied = query;
  const next = new Map<string, Target>();
  for (const {serial, state, transportId} of rows) {
    if (state !== "device") continue;
    const previous = observed.get(serial);
    next.set(serial, previous && (!detailed || previous.transportId === transportId)
      ? previous : { serial, transportId, generation: ++generation });
  }
  // Snapshots are immutable. If a target disappears, a new generation cannot
  // match the first snapshot completed while the selection was pending.
  for (const pending of selecting) pending.firstObserved ??= next;
  observed = next;
  return { rows, stdout };
}

export async function listDevices(ctx: Call): Promise<DeviceRow[]> {
  return (await inventory(ctx)).rows;
}

export async function resolveTarget(device: string | undefined, ctx: Call): Promise<Target> {
  const overlaps: Selection = { changes: new Set(changing) };
  selecting.add(overlaps);
  let rows: DeviceRow[];
  try {
    rows = await listDevices(ctx);
  } finally {
    selecting.delete(overlaps);
  }
  const matches = device === undefined ? rows : rows.filter(row => row.serial === device);
  if (!matches.length) throw new AdbError("NO_DEVICE", "Device not found");
  if (matches.length > 1) {
    throw new AdbError("DEVICE_AMBIGUOUS", "Select one unique device by serial", {
      onlineCount: rows.filter(row => row.state === "device").length
    });
  }
  const { serial, state, transportId } = matches[0];
  const key = endpointKey(serial) ?? serial;
  if (changing.has(key)) throw new AdbError("BUSY", "Connection is changing");
  if (overlaps.changes.has(key)) throw new AdbError("TARGET_CHANGED", "Connection changed during selection");
  if (state === "unauthorized" || state === "no permissions") {
    throw new AdbError("UNAUTHORIZED", "ADB access not authorized", { state });
  }
  if (state !== "device") throw new AdbError("DEVICE_OFFLINE", "Device is not online", { state });
  const target = observed.get(serial);
  if (!target || target.transportId !== transportId || overlaps.firstObserved?.get(serial) !== target) {
    throw new AdbError("TARGET_CHANGED", "Device changed during selection");
  }
  return target;
}

export async function checkTarget(target: Target, ctx: Call): Promise<DeviceRow> {
  const rows = await listDevices(ctx);
  const matches = rows.filter(row => row.serial === target.serial);
  if (matches.length !== 1 || matches[0].state !== "device" || matches[0].transportId !== target.transportId ||
      observed.get(target.serial)?.generation !== target.generation) {
    throw new AdbError("TARGET_CHANGED", "Device disconnected or transport changed");
  }
  return matches[0];
}

export function targetArgs(target: Target): string[] {
  return target.transportId ? ["-t", target.transportId] : ["-s", target.serial];
}

// Every operation blocks connection changes. Only equal resource keys block each other.
const active = new Map<string, Set<string | symbol>>();
const changing = new Set<string>();

export function acquire(target: Target, resources: string[] = []): Release {
  const key = endpointKey(target.serial) ?? target.serial;
  const leases = active.get(key) ?? new Set();
  const held = resources.length ? resources : [Symbol()];
  if (changing.has(key) || held.some(resource => leases.has(resource))) {
    throw new AdbError("BUSY", "Device resource already in use");
  }
  active.set(key, leases);
  for (const resource of held) leases.add(resource);
  return () => {
    for (const resource of held) leases.delete(resource);
    if (!leases.size) active.delete(key);
  };
}

export function acquireConnection(endpoint: string): Release {
  if (active.has(endpoint) || changing.has(endpoint)) {
    throw new AdbError("BUSY", "Connection has an active operation");
  }
  for (const pending of selecting) pending.changes.add(endpoint);
  changing.add(endpoint);
  return () => changing.delete(endpoint);
}
