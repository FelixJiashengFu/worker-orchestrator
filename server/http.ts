// Bound both chunked and compressed responses. Provider errors never echo the
// HTTP body, request headers, prompt or URL into a run or MCP error.
export async function readJson(stream: ReadableStream<Uint8Array> | null, maxBytes = 2_000_000): Promise<unknown> {
  if (!stream) throw new Error("Missing JSON body");
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "", bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes) throw new Error("Body too large");
      text += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export class ProviderError extends Error {
  constructor(public status: number, detail = "Provider request failed or returned invalid JSON") {
    super(status ? "Provider returned HTTP " + status : detail);
  }
}

export async function providerJson(
  url: string,
  key: string,
  method: "GET" | "POST" | "DELETE",
  body?: unknown,
  signal?: AbortSignal,
  timeoutMs = 20_000,
): Promise<unknown> {
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetch(url, {
      method,
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json", Accept: "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new ProviderError(response.status);
    }
    if (response.status === 204) return {};
    return await readJson(response.body);
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    if (timeout.aborted) throw new ProviderError(0, "Provider request timed out");
    if (signal?.aborted) throw new ProviderError(0, "Provider request aborted");
    if (e instanceof Error && e.message === "Body too large") throw new ProviderError(0, "Provider response exceeded size limit");
    if (e instanceof SyntaxError) throw new ProviderError(0, "Provider returned invalid JSON");
    throw new ProviderError(0);
  }
}
