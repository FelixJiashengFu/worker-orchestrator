function _importChat() {
  const pick = node('input');
  pick.type = 'file';
  pick.accept = '.json,.jsonl,.ndjson';
  const name = textbox('', '导入后的会话名称', 100);
  pick.onchange = () => {
    if (!name.value.trim() && pick.files[0]) name.value = pick.files[0].name.replace(/\.[a-z]+$/i, '').slice(0, 100);
  };
  modal('导入聊天记录', [
    field('会话文件', pick, '单个 JSON 或 JSONL 文件，支持本应用及常见的 Claude Code、Codex、pi 消息格式。'),
    field('标题', name),
    note('仅保存解析出的用户和助手文字。请自行核对来源，不要导入含密钥的材料。导入后默认不将历史发给新模型。'),
  ], async () => {
    const file = pick.files[0];
    if (!file || file.size > 8000000) throw new Error('请选择 8 MB 以内的记录。');
    const { preview: p } = await direct('importPreview', { title: name.value, content: await file.text() });
    modal('核对导入内容', [
      note(p.title + ' · ' + p.count + ' 条可见消息，以下预览前四条。'),
      ...p.first.map((m) => detailBox(m.author, m.text, true)),
    ], async () => {
      const data = await direct('importConfirm', { token: p.token });
      sheet.close();
      await _readChat(data.id);
    }, '导入到本机');
    return false;
  }, '预览记录');
}
async function _versions(entry) {
  const { versions } = await direct('artifactHistory', { id: entry.id });
  const list = el('div', 'entries');
  for (const v of versions) {
    list.append(btn('版本 ' + v.revision + ' · ' + new Date(v.updated).toLocaleString('zh-CN'), async () => {
      const { data } = await direct('artifactHistory', { id: entry.id, revision: v.revision });
      modal('查看历史版本', [note(data.title), node('pre', data.body, 'proposal')], async () => {
        await direct('librarySave', { kind: 'artifact', id: entry.id, revision: entry.revision, data });
        await _customize('artifact');
        toast('历史内容已另存为新版本');
      }, '恢复为新版本');
    }, 'clock'));
  }
  modal(
    '版本历史',
    [
      note('当前为第 ' + entry.revision + ' 版。最多保留最近 12 个旧版本。'),
      list.children.length ? list : note('尚未修改过这份产物。'),
    ],
    null,
    '',
    '关闭',
  );
}
function _interactive(data) {
  const overview = note(
    '将在隔离框中运行这份代码。它不能读取对话、打开弹窗、提交表单或使用网络接口，但复杂脚本仍可能占用设备资源。请仅运行可信的内容。',
  );
  modal('检查后运行', [overview, node('pre', data.body, 'proposal')], () => {
    const frame = node('iframe', null, 'prototype');
    frame.title = data.title;
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute(
      'allow',
      'camera \u0027none\u0027; microphone \u0027none\u0027; geolocation \u0027none\u0027; clipboard-read \u0027none\u0027; clipboard-write \u0027none\u0027',
    );
    frame.referrerPolicy = 'no-referrer';
    const prefix =
      '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \u0027none\u0027; script-src \u0027unsafe-inline\u0027; style-src \u0027unsafe-inline\u0027; img-src data: blob:; connect-src \u0027none\u0027; form-action \u0027none\u0027; base-uri \u0027none\u0027; frame-src \u0027none\u0027; worker-src \u0027none\u0027"><meta name="viewport" content="width=device-width"><style>body{background:white;color:#252520;font:15px/1.55 system-ui;margin:14px}button,input{font:inherit}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style>';
    const js = ['js', 'javascript'].includes(data.format.toLowerCase());
    const code = js
      ? '<pre id="result"></pre><script>const print=(...values)=>document.querySelector("#result").append(values.map(v=>typeof v==="object"?JSON.stringify(v):String(v)).join(" ")+"\\n");console.log=console.warn=console.error=print;onerror=message=>print(message);<\/script><script>' +
        data.body.replace(/<\/script/gi, '<\\/script') + '<\/script>'
      : data.body;
    const load = () => {
      frame.srcdoc = prefix + code;
    };
    const host = el('div', 'file-preview', frame);
    const controls = el(
      'div',
      'row',
      btn('重新加载', load, 'refresh'),
      btn('查看源码', () => _previewDirect(data), 'file'),
    );
    modal('交互预览 · ' + data.title, [controls, host], null, '', '停止并关闭');
    load();
    return false;
  }, '运行预览');
}
