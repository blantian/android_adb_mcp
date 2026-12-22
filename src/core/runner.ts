import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { AdbError } from "./result";

export type Call = { signal: AbortSignal; deadline: number };
export type ExecResult = { stdout: string; stderr: string };
export type RunningAdb = {
  stdout: Readable;
  closed: Promise<{ stderr: string }>;
  terminate: (reason?: AdbError) => void;
};

const TEXT_LIMIT = 10 * 1024 * 1024;
const STDERR_LIMIT = 64 * 1024;
const lifetime = new AbortController();

export function stopRunner(): void {
  lifetime.abort();
}

export function callContext(signal?: AbortSignal, timeoutMs = 15_000): Call {
  return {
    signal: signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal,
    deadline: performance.now() + timeoutMs
  };
}

export function remaining(ctx: Call): number {
  if (ctx.signal.aborted) throw new AdbError("CANCELLED", "Request cancelled");
  const ms = Math.ceil(ctx.deadline - performance.now());
  if (ms <= 0) throw new AdbError("TIMEOUT", "Request deadline exceeded");
  return ms;
}

// The caller consumes stdout as bytes. Only close (not exit or kill) releases the caller's lease.
export function spawnAdb(argv: string[], ctx: Call): RunningAdb {
  const started = performance.now();
  const budget = remaining(ctx);
  if (argv.some(value => value.includes("\0"))) {
    throw new AdbError("INVALID_ARGUMENT", "Unexpected NUL in ADB argument");
  }
  const child = spawn(process.env.ADB_PATH || "adb", argv, {
    shell: false, stdio: ["ignore", "pipe", "pipe"], windowsHide: true
  });
  let failure: AdbError | undefined;
  let force: NodeJS.Timeout | undefined;
  let done = false;
  const stderr: Buffer[] = [];
  let size = 0;
  const terminate = (reason = new AdbError("CANCELLED", "Request cancelled", {remoteState: "unknown"})) => {
    if (failure || done) return;
    failure = reason;
    child.kill("SIGTERM");
    force = setTimeout(() => child.kill("SIGKILL"), 2000);
  };
  const cancel = () => terminate();
  const timer = setTimeout(() => terminate(
    new AdbError("TIMEOUT", "ADB command timed out", {remoteState: "unknown"})
  ), budget);
  ctx.signal.addEventListener("abort", cancel, {once: true});
  child.stderr.on("data", (buf: Buffer) => {
    if (size < STDERR_LIMIT) stderr.push(buf.subarray(0, STDERR_LIMIT - size));
    size += buf.length;
  });
  const streamError = () => terminate(new AdbError("ADB_FAILED", "ADB pipe failed"));
  child.stderr.on("error", streamError);
  child.stdout.on("error", streamError);
  const closed = new Promise<{stderr: string}>((resolve, reject) => {
    child.once("error", error => {
      failure ??= (error as NodeJS.ErrnoException).code === "ENOENT"
        ? new AdbError("ADB_NOT_FOUND", "Check ADB_PATH or install Android platform-tools")
        : new AdbError("ADB_FAILED", "Could not run ADB");
    });
    child.once("close", (code, signal) => {
      done = true;
      clearTimeout(timer);
      clearTimeout(force);
      ctx.signal.removeEventListener("abort", cancel);
      if (Number(process.env.LOG_LEVEL) >= 3) {
        // Log only the ADB verb, never the serial, arguments or command output.
        const verb = argv[0] === "-s" || argv[0] === "-t" ? argv[2] : argv[0];
        console.error("[DEBUG] adb", verb, "exitCode=" + code, "elapsedMs=" + Math.round(performance.now() - started));
      }
      const diagnostic = Buffer.concat(stderr).toString("utf8").trim();
      if (failure) reject(failure);
      else if (code !== 0) reject(new AdbError("ADB_FAILED", "ADB exited unsuccessfully", {
        exitCode: code, signal, stderr: diagnostic
      }));
      else resolve({stderr: diagnostic});
    });
  });
  return { stdout: child.stdout, closed, terminate };
}

export async function runText(argv: string[], ctx: Call): Promise<ExecResult> {
  const task = spawnAdb(argv, ctx);
  const chunks: Buffer[] = [];
  let bytes = 0;
  task.stdout.on("data", (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes > TEXT_LIMIT) {
      task.terminate(new AdbError("OUTPUT_LIMIT", "ADB text exceeds 10 MiB"));
    } else chunks.push(chunk);
  });
  const { stderr } = await task.closed;
  return { stdout: Buffer.concat(chunks).toString("utf8"), stderr };
}
