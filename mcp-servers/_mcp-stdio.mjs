import { createInterface } from "node:readline";

const VERSION = "2025-03-26";

export function tool(name, description, properties, handler, {
  required = [], readOnlyHint = true, destructiveHint = false, openWorldHint = false,
} = {}) {
  const definition = {
    name, description,
    inputSchema: { type: "object", properties, required, additionalProperties: false },
    annotations: { readOnlyHint, destructiveHint, openWorldHint },
  };
  return { definition, handler };
}

export function boundedInteger(value, fallback, min, max) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value)) throw new Error("数值参数必须为整数。");
  return Math.max(min, Math.min(max, value));
}

export function choice(value, fallback, allowed) {
  if (value === undefined) return fallback;
  if (!allowed.includes(value)) throw new Error(`参数须为 ${allowed.join("、")} 之一。`);
  return value;
}

export function clip(text, length) {
  return Array.from(typeof text === "string" ? text : "").slice(0, length).join("");
}

function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function result(value, isError = false) {
  return { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }], isError };
}

export async function serveStdio(name, tools, { redact = (text) => text } = {}) {
  const byName = new Map(tools.map((entry) => [entry.definition.name, entry]));
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
  const send = (id, payload) => { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...payload }) + "\n"); };
  const error = (id, code, message) => send(id, { error: { code, message } });
  for await (const line of lines) {
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      error(null, -32700, "无效的 JSON。");
      continue;
    }
    if (!object(request) || request.jsonrpc !== "2.0" || typeof request.method !== "string"
      || (request.id !== undefined && !["string", "number"].includes(typeof request.id))) {
      error(null, -32600, "无效的 JSON-RPC 请求。");
      continue;
    }
    const { id, method, params } = request;
    if (id === undefined) continue;
    switch (method) {
      case "initialize":
        send(id, { result: { protocolVersion: VERSION, capabilities: { tools: {} }, serverInfo: { name, version: "1.0.0" } } });
        break;
      case "ping":
        send(id, { result: {} });
        break;
      case "tools/list":
        send(id, { result: { tools: tools.map(({ definition }) => definition) } });
        break;
      case "tools/call": {
        try {
          const entry = object(params) && byName.get(params.name);
          if (!entry) throw new Error("MCP 工具不存在或名称无效。");
          const args = params.arguments === undefined ? {} : params.arguments;
          if (!object(args)) throw new Error("工具参数须为 JSON 对象。");
          const response = result(await entry.handler(args));
          response.content[0].text = redact(response.content[0].text);
          send(id, { result: response });
        } catch (failure) {
          const message = failure instanceof Error ? failure.message : "MCP 工具执行失败。";
          send(id, { result: result(redact(message), true) });
        }
        break;
      }
      default:
        error(id, -32601, "不支持该 MCP 方法。");
    }
  }
}
