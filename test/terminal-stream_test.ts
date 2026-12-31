import { strict as assert } from "node:assert";
import { Buffer } from "node:buffer";
import { once } from "node:events";
import { createServer } from "node:net";
import { join } from "node:path";
import { closeTerminalStreams, terminalStream } from "../server/terminal-stream.ts";

function packet(id: number, kind: number, body: string | Buffer) {
  const data = Buffer.from(body);
  const h = Buffer.alloc(9);
  h.writeUInt32LE(id);
  h.writeUInt8(kind, 4);
  h.writeUInt32LE(data.length, 5);
  return Buffer.concat([h, data]);
}
Deno.test("live herdr observation preserves split frames in order and sends only acknowledgements", async () => {
  const root = Deno.makeTempDirSync({ prefix: "wo-stream-" });
  const path = Deno.build.os === "windows"
    ? "\\\\.\\pipe\\wo-test-" + crypto.randomUUID()
    : join(Deno.realPathSync(root), "local.sock");
  const paints = "sample \u001b[32m当前工作\u001b[0m";
  const service = createServer((socket) => {
    let data = Buffer.alloc(0), hello = false;
    socket.on("data", (chunk) => {
      data = Buffer.concat([data, chunk]);
      if (!hello) {
        const nl = data.indexOf(10);
        if (nl < 0) return;
        const request = JSON.parse(data.toString("utf8", 0, nl));
        assert.equal(request.method, "hello");
        assert.equal(request.params.framed, true);
        hello = true;
        data = data.subarray(nl + 1);
        socket.write('{"id":0,"jsonrpc":"2.0","result":{"framed":true}}\n');
      }
      while (data.length >= 9) {
        const n = data.readUInt32LE(5);
        if (data.length < 9 + n) return;
        const id = data.readUInt32LE(0), kind = data[4], payload = data.subarray(9, 9 + n);
        data = data.subarray(9 + n);
        if (!id) {
          const rpc = JSON.parse(payload.toString());
          assert.equal(rpc.method, "terminal.attach");
          assert.equal(rpc.params.observe, true);
          assert.equal(rpc.params.terminal, "t3");
          const response = packet(
            0,
            0,
            JSON.stringify({ id: 1, result: { channel: 11, terminal: { address: "t3", cols: 89, rows: 24 } } }),
          );
          socket.write(Buffer.concat([packet(11, 3, Buffer.from([100, 0, 40, 0])), response.subarray(0, 7)]));
          const stream = packet(11, 0, paints);
          socket.write(Buffer.concat([response.subarray(7), stream.subarray(0, 11)]));
          socket.write(stream.subarray(11));
        } else {
          assert.equal(id, 11);
          assert.equal(kind, 1);
          assert.equal(payload.readUInt32LE(), Buffer.byteLength(paints));
          socket.end(packet(11, 2, "{}"));
        }
      }
    });
  });
  service.listen(path);
  await once(service, "listening");
  const act = (params: Record<string, unknown>) => terminalStream("panel", params, () => path);
  try {
    await assert.rejects(terminalStream("embedded", { mode: "open", terminal: "t3" }, () => path));
    await assert.rejects(act({ mode: "open", terminal: "remote/t3" }));
    const opened = await act({ mode: "open", terminal: "t3" });
    assert("id" in opened);
    const updates = [];
    for (let i = 0; i < 8; i++) {
      const r = await act({ mode: "read", id: opened.id });
      assert("paints" in r);
      updates.push(...(r.paints || []));
      if (r.ended) break;
    }
    assert.deepEqual(updates, [{ cols: 89, rows: 24 }, { cols: 100, rows: 40 }, {
      bytes: Buffer.from(paints).toString("base64"),
    }]);
    assert.deepEqual(await act({ mode: "read", id: opened.id }), { ended: true, paints: [] });
  } finally {
    closeTerminalStreams();
    await new Promise<void>((resolve) => service.close(() => resolve()));
    Deno.removeSync(root, { recursive: true });
  }
});
Deno.test("launcher and assistant have no paired dependency on another chat app", async () => {
  const files = [
    "../scripts/panel.ts",
    "../scripts/desktop.ts",
    "../server/panel.ts",
    "../deno.json",
    "../package.json",
  ];
  for (const folder of ["../server/assistant", "../server/inbox", "../server/mobile"]) {
    for await (const item of Deno.readDir(new URL(folder + "/", import.meta.url))) {
      if (item.isFile && /\.(ts|js|html)$/.test(item.name) && !item.name.startsWith(".")) {
        files.push(folder + "/" + item.name);
      }
    }
  }
  for (const file of files) {
    const body = await Deno.readTextFile(new URL(file, import.meta.url));
    assert.doesNotMatch(body, /\balma(?:\.app|\.now)?\b|\/api\/companion/i, file);
  }
});
