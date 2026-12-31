// The desktop and phone derive the same code independently from the agreed DTLS certificates.
const _rtc = (() => {
  function fingerprint(sdp) {
    const values = new Set(
      Array.from(sdp.matchAll(/^a=fingerprint:sha-256 ([\da-f:]+)\r?$/gim), (m) => m[1].toUpperCase()),
    );
    const value = [...values][0];
    if (values.size !== 1 || !/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(value)) {
      throw new Error('无法核对本次连接的证书。');
    }
    return value;
  }
  async function code(pc) {
    const parts = [pc.localDescription, pc.remoteDescription].map((d) => fingerprint(d.sdp)).sort();
    if (parts[0] === parts[1]) throw new Error('配对证书重复。');
    const bytes = new TextEncoder().encode('Worker Orchestrator DTLS v1\n' + parts.join('\n'));
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return String(new DataView(hash).getUint32(0) % 1000000).padStart(6, '0');
  }
  async function transform(bytes, compress) {
    const stream = compress ? new CompressionStream('gzip') : new DecompressionStream('gzip');
    const reader = new Blob([bytes]).stream().pipeThrough(stream).getReader();
    const parts = [];
    let total = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > 130000) {
        await reader.cancel();
        throw new Error('配对信息超出限制。');
      }
      parts.push(value);
    }
    return new Uint8Array(await new Blob(parts).arrayBuffer());
  }
  async function pack(kind, sdp) {
    fingerprint(sdp);
    const bytes = await transform(new TextEncoder().encode(sdp), true);
    let value = '';
    for (const b of bytes) value += String.fromCharCode(b);
    return 'wo1.' + kind + '.' + btoa(value).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  }
  async function unpack(kind, text) {
    try {
      const [v, type, data, extra] = text.trim().split('.');
      if (
        extra !== undefined || v !== 'wo1' || kind !== type || !data || data.length > 100000 ||
        !/^[a-zA-Z0-9_-]+$/.test(data)
      ) throw new Error();
      const value = atob(data.replaceAll('-', '+').replaceAll('_', '/'));
      const bytes = Uint8Array.from(value, (c) => c.charCodeAt(0));
      const sdp = new TextDecoder().decode(await transform(bytes, false));
      if (!sdp.startsWith('v=0') || !sdp.includes('m=application')) throw new Error();
      fingerprint(sdp);
      return sdp;
    } catch {
      throw new Error('配对信息无效，请复制完整内容并核对方向。');
    }
  }
  function config(address, username, password) {
    const url = address.trim();
    if (!url) return {};
    if (!/^(?:stun|turns):(?:[\w.-]+|\[[0-9a-f:]+\])(?::\d{1,5})?(?:\?transport=(?:tcp|udp))?$/i.test(url)) {
      throw new Error('请输入有效的 stun: 或 turns: 地址。');
    }
    const turn = /^turns:/i.test(url);
    if (turn && (!username || !password)) throw new Error('使用 TURN 时需要临时用户名和密码。');
    return { iceServers: [turn ? { urls: url, username, credential: password } : { urls: url }] };
  }
  return { code, pack, unpack, config };
})();
