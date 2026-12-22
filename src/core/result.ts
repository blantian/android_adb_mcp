import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export class AdbError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {}
  ) {
    super(message);
  }
}

export function textResult(text: string): CallToolResult {
  return { content: [{ type: "text", text }] };
}

export function jsonResult(data: unknown, meta: {
  device: string | null;
  elapsedMs: number;
  warnings?: string[];
}): CallToolResult {
  return textResult(JSON.stringify({ ok: true, warnings: [], ...meta, data }));
}

export function toolError(error: unknown): CallToolResult {
  const failure = error instanceof AdbError ? error : new AdbError("ADB_FAILED", "Operation failed");
  return {
    isError: true,
    ...textResult(JSON.stringify({
      ok: false, code: failure.code, message: failure.message, details: failure.details,
      retryable: failure.code === "BUSY"
    }))
  };
}

export async function handle(action: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await action();
  } catch (error) {
    return toolError(error);
  }
}
