import { Buffer } from "node:buffer";
import { InboxError } from "../inbox-index.ts";
import { containsSecret } from "../inbox-catalog.ts";
import { readJson } from "../http.ts";
import { fail, type Fields, fields, number, obj, rows, scrub, string } from "./common.ts";
import { connection, type Protocol, type Route, statusError } from "./providers.ts";

export interface ImagePart {
  title: string;
  mime: "image/png" | "image/jpeg" | "image/webp";
  data: string;
}
export interface Line {
  role: "user" | "assistant";
  text: string;
  images?: ImagePart[];
}
export interface ToolSpec {
  name: string;
  description: string;
  schema: Fields;
}
export interface ToolRequest {
  name: string;
  args: Fields;
}
export interface Completion {
  text: string;
  input: number | null;
  output: number | null;
  tools: ToolRequest[];
  partial: boolean;
}
export interface Generation {
  system: string;
  lines: Line[];
  tools: ToolSpec[];
  effort: "auto" | "low" | "medium" | "high" | "max";
  temperature?: number;
  stream: boolean;
}
export function parseImages(raw: unknown): ImagePart[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 4) fail("每轮最多附上 4 张图片。");
  let total = 0;
  return raw.map((v) => {
    const { title, mime, data } = fields(v, ["title", "mime", "data"]);
    if (typeof data !== "string" || !data || data.length > 6 * 1024 * 1024 || !/^[a-z0-9+/]+={0,2}$/i.test(data)) {
      fail("图片格式或大小不正确。");
    }
    const bytes = Buffer.from(data, "base64");
    if ((total += bytes.length) > 6 * 1024 * 1024 || bytes.toString("base64") !== data) fail("图片合计最多 6 MiB。");
    if (mime !== "image/png" && mime !== "image/jpeg" && mime !== "image/webp") fail("请使用 PNG、JPEG 或 WebP。");
    const valid = mime === "image/png"
      ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : mime === "image/jpeg"
      ? bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
      : bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
    if (!valid) fail("无法识别的图片。");
    return { title: string(title, "图片名称", 160), mime, data };
  });
}
function imageUrl(i: ImagePart) {
  return "data:" + i.mime + ";base64," + i.data;
}
export function buildRequest(route: Route, g: Generation) {
  const { model, protocol, output } = route;
  const { system, lines, effort, stream, tools, temperature } = g;
  const strength = effort === "max" ? "high" : effort;
  const functions = tools.map((t) => ({ name: t.name, description: t.description, parameters: t.schema }));
  if (protocol === "anthropic") {
    const body: Fields = {
      model,
      max_tokens: output,
      stream,
      system,
      messages: lines.map((l) => ({
        role: l.role,
        content: [
          ...(l.images || []).map((i) => ({
            type: "image",
            source: { type: "base64", media_type: i.mime, data: i.data },
          })),
          { type: "text", text: l.text },
        ],
      })),
    };
    if (tools.length) {
      body.tools = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema }));
    }
    if (effort !== "auto") {
      body.thinking = { type: "adaptive" };
      body.output_config = { effort };
    } else if (temperature !== undefined) body.temperature = temperature;
    return { path: "/messages", body };
  }
  if (protocol === "gemini") {
    const generationConfig: Fields = { maxOutputTokens: output };
    if (temperature !== undefined) generationConfig.temperature = temperature;
    if (effort !== "auto") generationConfig.thinkingConfig = { thinkingLevel: strength.toUpperCase() };
    const body: Fields = {
      systemInstruction: { parts: [{ text: system }] },
      generationConfig,
      contents: lines.map((l) => ({
        role: l.role === "assistant" ? "model" : "user",
        parts: [{ text: l.text }, ...(l.images || []).map((i) => ({ inlineData: { mimeType: i.mime, data: i.data } }))],
      })),
    };
    if (tools.length) body.tools = [{ functionDeclarations: functions }];
    return {
      path: "/models/" + encodeURIComponent(model.replace(/^models\//, "")) +
        (stream ? ":streamGenerateContent?alt=sse" : ":generateContent"),
      body,
    };
  }
  if (protocol === "responses") {
    const body: Fields = {
      model,
      stream,
      store: false,
      instructions: system,
      max_output_tokens: output,
      input: lines.map((l) => ({
        role: l.role,
        content: l.images?.length
          ? [
            { type: "input_text", text: l.text },
            ...l.images.map((i) => ({ type: "input_image", image_url: imageUrl(i) })),
          ]
          : l.text,
      })),
    };
    if (effort !== "auto") body.reasoning = { effort: effort === "max" ? "xhigh" : effort };
    else if (temperature !== undefined) body.temperature = temperature;
    if (tools.length) body.tools = functions.map((f) => ({ type: "function", ...f, strict: false }));
    return { path: "/responses", body };
  }
  const messages = [
    ...(system ? [{ role: "system", content: system }] : []),
    ...lines.map((l) => ({
      role: l.role,
      content: l.images?.length
        ? [
          { type: "text", text: l.text },
          ...l.images.map((i) => ({ type: "image_url", image_url: { url: imageUrl(i) } })),
        ]
        : l.text,
    })),
  ];
  const body: Fields = { model, messages, stream };
  if (route.source === "openai" || route.source === "azure") body.max_completion_tokens = output;
  else body.max_tokens = output;
  if (stream && !["ollama", "studio"].includes(route.source)) body.stream_options = { include_usage: true };
  if (temperature !== undefined) body.temperature = temperature;
  if (effort !== "auto") body.reasoning_effort = strength;
  if (tools.length) body.tools = functions.map((f) => ({ type: "function", function: f }));
  return { path: "/chat/completions", body };
}
function count(v: unknown, prior: number | null) {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : prior;
}
function asText(value: unknown) {
  return typeof value === "string" ? value : "";
}
const limit = 128000;
class Decoder {
  text = "";
  input: number | null = null;
  output: number | null = null;
  ended = false;
  partial = false;
  calls = new Map<number, { name: string; arguments: string }>();
  constructor(private protocol: Protocol) {}
  private append(v: unknown) {
    this.text += asText(v);
    if (this.text.length > limit) fail("回复过长，已停止读取。请缩小本轮问题。", 413);
  }
  private tool(index: unknown, name: unknown, args: unknown, mode: "append" | "set" = "append") {
    const i = number(index, 256);
    const entry = this.calls.get(i) || { name: "", arguments: "" };
    if (name) entry.name = asText(name);
    if (args !== undefined) {
      const s = typeof args === "string" ? args : JSON.stringify(args);
      entry.arguments = (mode === "append" ? entry.arguments : "") + s;
    }
    if (this.calls.size >= 16 && !this.calls.has(i) || entry.arguments.length > 32000) {
      fail("模型请求的工具参数过大。", 413);
    }
    this.calls.set(i, entry);
  }
  private usage(value: unknown) {
    const u = obj(value);
    this.input = count(u.input_tokens ?? u.prompt_tokens ?? u.promptTokenCount, this.input);
    this.output = count(u.output_tokens ?? u.completion_tokens ?? u.candidatesTokenCount, this.output);
  }
  consume(raw: unknown) {
    const v = fields(raw);
    if (v.error || v.type === "error" || v.type === "response.failed") {
      fail("模型未能完成本轮回复，请检查模型设置。", 409);
    }
    this.usage(v.usage ?? v.usageMetadata);
    if (this.protocol === "chat") {
      const choice = rows(v.choices)[0];
      if (!choice) return;
      const m = obj(choice.delta ?? choice.message);
      this.append(m.content ?? m.refusal);
      for (const [i, call] of rows(m.tool_calls).entries()) {
        const f = obj(call.function);
        this.tool(call.index ?? i, f.name, f.arguments);
      }
      if (choice.finish_reason) {
        this.ended = true;
        this.partial = choice.finish_reason === "length" || choice.finish_reason === "content_filter";
      }
    } else if (this.protocol === "responses") {
      if (v.type === "response.output_text.delta" || v.type === "response.refusal.delta") this.append(v.delta);
      if (v.type === "response.output_item.added" && obj(v.item).type === "function_call") {
        this.tool(v.output_index, obj(v.item).name, undefined);
      }
      if (v.type === "response.function_call_arguments.delta") this.tool(v.output_index, null, v.delta);
      if (v.type === "response.function_call_arguments.done") this.tool(v.output_index, v.name, v.arguments, "set");
      if (v.type === "response.output_item.done" && obj(v.item).type === "function_call") {
        this.tool(v.output_index, obj(v.item).name, obj(v.item).arguments, "set");
      }
      const result = v.response ? obj(v.response) : v;
      if (v.type === "response.completed" || v.type === "response.incomplete" || Array.isArray(v.output)) {
        this.ended = true;
        this.partial = result.status === "incomplete" || v.type === "response.incomplete";
        this.usage(result.usage);
        const collect = !this.text;
        for (const [i, item] of rows(result.output).entries()) {
          if (item.type === "function_call") this.tool(i, item.name, item.arguments, "set");
          if (collect && item.type === "message") {
            for (const c of rows(item.content)) {
              if (c.type === "output_text" || c.type === "refusal") this.append(c.text ?? c.refusal);
            }
          }
        }
        if (!this.text) this.append(result.output_text);
      }
    } else if (this.protocol === "anthropic") {
      this.usage(obj(v.message).usage);
      const block = obj(v.content_block), delta = obj(v.delta);
      if (block.type === "tool_use") {
        this.tool(v.index, block.name, Object.keys(obj(block.input)).length ? block.input : undefined);
      }
      if (block.type === "text") this.append(block.text);
      if (delta.type === "input_json_delta") this.tool(v.index, null, delta.partial_json);
      if (delta.type === "text_delta") this.append(delta.text);
      for (const [i, c] of rows(v.content).entries()) {
        if (c.type === "text") this.append(c.text);
        if (c.type === "tool_use") this.tool(i, c.name, c.input, "set");
      }
      if (v.type === "message_stop" || v.stop_reason) this.ended = true;
      if ((v.stop_reason ?? delta.stop_reason) === "max_tokens") this.partial = true;
    } else {
      const c = rows(v.candidates)[0];
      if (!c) return;
      if (c.finishReason) {
        this.ended = true;
        this.partial = c.finishReason !== "STOP";
      }
      for (const part of rows(obj(c.content).parts)) {
        if (!part.thought) this.append(part.text);
        if (part.functionCall) {
          const f = obj(part.functionCall);
          this.tool(this.calls.size, f.name, f.args, "set");
        }
      }
    }
  }
  result(streamed: boolean, secret: string): Completion {
    const tools: ToolRequest[] = [];
    for (const call of this.calls.values()) {
      if (secret && call.arguments.includes(secret) || containsSecret(call.arguments)) {
        fail("工具参数疑似含有密钥，已停止处理。");
      }
      try {
        const name = string(call.name, "工具名", 64);
        if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error();
        tools.push({ name, args: fields(JSON.parse(call.arguments || "{}")) });
      } catch {
        fail("模型返回的工具请求不完整，未执行任何操作。");
      }
    }
    const text = publicText(this.text, secret);
    if (!text && !tools.length) fail("模型没有返回可显示的文字。请确认模型可用或增加输出上限。", 409);
    return { text, input: this.input, output: this.output, tools, partial: this.partial || streamed && !this.ended };
  }
}
function publicText(text: string, key: string) {
  const safe = key ? text.replaceAll(key, "[hidden]") : text;
  return scrub(safe.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, "").trim(), limit);
}

async function readEvents(stream: ReadableStream<Uint8Array>, decoder: Decoder, update: () => void) {
  const reader = stream.getReader(), utf = new TextDecoder("utf-8", { fatal: true });
  let pending = "", event: string[] = [], size = 0;
  function flush() {
    const data = event.join("\n").trim();
    event = [];
    if (!data) return;
    if (data === "[DONE]") {
      decoder.ended = true;
      return;
    }
    decoder.consume(JSON.parse(data));
    update();
  }
  function line(s: string) {
    if (!s) {
      flush();
      return;
    }
    if (s.startsWith("data:")) event.push(s.slice(5).trimStart());
    else if (s.startsWith("{")) {
      decoder.consume(JSON.parse(s));
      update();
    }
  }
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((size += value.length) > 8 * 1024 * 1024) fail("模型返回数据过大。", 413);
      pending += utf.decode(value, { stream: true });
      const lines = pending.split(/\r?\n/);
      pending = lines.pop()!;
      for (const value of lines) line(value);
    }
    pending += utf.decode();
    if (pending) line(pending);
    flush();
  } finally {
    await reader.cancel().catch(() => {});
  }
}
export async function generate(route: Route, g: Generation, signal: AbortSignal, progress: (text: string) => void) {
  const { path, body } = buildRequest(route, g);
  const { headers, key } = connection(route);
  const timeout = AbortSignal.timeout(240000);
  let last = 0;
  try {
    if (g.stream) headers.Accept = "text/event-stream, application/json";
    const response = await fetch(route.base + path, {
      method: "POST",
      headers,
      redirect: "error",
      body: JSON.stringify(body),
      signal: AbortSignal.any([timeout, signal]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      statusError(response.status);
    }
    if (!response.body) fail("服务没有返回数据。", 409);
    const decoder = new Decoder(route.protocol);
    const streamed = /event-stream|ndjson/i.test(response.headers.get("content-type") || "");
    if (streamed) {
      await readEvents(response.body, decoder, () => {
        if (Date.now() - last < 160) return;
        last = Date.now();
        let size = key ? Math.min(decoder.text.length, key.length - 1) : 0;
        while (size > 0 && !decoder.text.endsWith(key.slice(0, size))) size--;
        progress(publicText(size ? decoder.text.slice(0, -size) : decoder.text, key));
      });
    } else decoder.consume(await readJson(response.body, 8 * 1024 * 1024));
    return decoder.result(streamed, key);
  } catch (e) {
    if (signal.aborted) fail("已停止生成。", 409);
    if (timeout.aborted) fail("模型响应超时，已停止等待。", 408);
    if (e instanceof InboxError) throw e;
    fail("未能读取模型回复，请检查服务、网络或协议设置。", 409);
  }
}
