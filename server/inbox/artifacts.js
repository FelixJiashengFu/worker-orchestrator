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
    frame.onload = () => frame.setAttribute('aria-busy', 'false');
    const load = () => {
      frame.setAttribute('aria-busy', 'true');
      frame.srcdoc = prefix + code;
    };
    load();
    const host = el('div', 'file-preview', frame);
    const controls = el(
      'div',
      'row',
      btn('重新加载', load, 'refresh'),
      btn('查看源码', () => _previewDirect(data), 'file'),
    );
    modal('交互预览 · ' + data.title, [controls, host], null, '', '停止并关闭');
    return false;
  }, '运行预览');
}

function _archiveDialog() {
  const project = select([['', '全部项目'], ...(state.list?.collections || []).map((p) => [p.id, p.name])], '');
  const archived = boolField('包含归档对话', true);
  const picker = node('input');
  picker.type = 'file';
  picker.accept = '.json';
  const restore = async () => {
    const file = picker.files[0];
    if (!file || file.size > 8_000_000) throw new Error('请选择 8 MB 以内的对话备份。');
    const { preview: p } = await direct('restorePreview', { copy: JSON.parse(await file.text()) });
    modal('核对备份', [
      note(
        '将新增 ' + p.titles.length + ' 条对话和 ' + p.count +
          ' 条消息。不会覆盖已有记录。导入后不关联原项目，默认关闭历史、记忆和工具。',
      ),
      detailBox('对话标题', p.titles.join('\n'), true),
    ], async () => {
      const result = await direct('restoreConfirm', { token: p.token });
      await aiDirectory();
      toast('已恢复 ' + result.restored + ' 条对话');
    }, '确认恢复');
  };
  const download = async (offset = 0, part = 1) => {
    const data = await direct('exportArchive', { offset, project: project.value, archived: archived.input.checked });
    if (!data.copy.chats.length) throw new Error('没有可导出的已完成对话。');
    const title = 'Orchestrator-' + new Date().toISOString().slice(0, 10) + '-' + part;
    saveText(title, JSON.stringify(data.copy), 'wo-chats.json');
    if (data.next !== null) {
      modal(
        '分卷备份',
        [note(
          '已导出 ' + data.next + ' / ' + data.count + ' 条对话。请保持会话列表不变，依次下载所有分卷，再逐份恢复。',
        )],
        () => download(data.next, part + 1),
        '继续下载',
      );
      return false;
    }
    toast('已导出 ' + data.count + ' 条对话');
  };
  modal(
    '备份和恢复对话',
    [
      field('导出范围', project),
      archived.label,
      note(
        '备份包含已完成的消息正文、标题、分组、收藏及时间。忽略生成中的对话、原图、系统指令、密钥、草稿和工具授权。文件是明文，请妥善保管。',
      ),
      sectionHeading('从备份恢复'),
      field('选择对话备份', picker),
      btn('预览备份', restore, 'upload'),
    ],
    () => download(),
    '导出备份',
  );
}

const canvasDrafts = new Map();
function _artifactPane(data) {
  if (!matchMedia('(min-width: 1060px)').matches || ai.view !== 'chat') return _previewDirect(data);
  const key = ai.detail.chat.id + ':' + data.format + ':' + data.body;
  if (!canvasDrafts.has(key) && canvasDrafts.size >= 16) canvasDrafts.delete(canvasDrafts.keys().next().value);
  const draft = canvasDrafts.get(key) ||
    { body: data.body, title: data.title.slice(0, 100), format: data.format.slice(0, 30) || 'text' };
  canvasDrafts.set(key, draft);
  const host = $('inspect');
  host.setAttribute('aria-label', '产物工作区');
  desk.dataset.canvas = 'open';
  const name = textbox(draft.title, '产物标题', 100);
  name.setAttribute('aria-label', '产物标题');
  const indicator = node('small', '本窗口的草稿');
  const area = el('div', 'canvas-content');
  const tabs = el('div', 'mini-tabs');
  const save = btn(
    '保存版本',
    async () => {
      const saved = await direct('librarySave', {
        kind: 'artifact',
        id: draft.id,
        revision: draft.revision,
        data: { title: draft.title, format: draft.format, body: draft.body },
      });
      draft.id = saved.item.id;
      draft.revision = saved.item.revision;
      draft.savedBody = saved.item.data.body;
      draft.savedTitle = saved.item.data.title;
      stateLabel();
      toast('已保存到产物库');
    },
    'save',
    'primary',
  );
  const close = () => {
    desk.dataset.canvas = '';
    host.replaceChildren();
    host.setAttribute('aria-label', '会话信息');
    $('ai-input')?.focus({ preventScroll: true });
  };
  const header = el(
    'div',
    'canvas-top',
    name,
    ib('复制产物', () => copy(draft.body), 'copy'),
    ib('更多产物操作', () =>
      _previewDirect(
        { title: draft.title, format: draft.format, body: draft.body },
        draft.id ? { id: draft.id, revision: draft.revision, data: draft } : null,
      ), 'more'),
    ib('收起产物工作区', close, 'close'),
  );
  const stateLabel = () => {
    const clean = draft.id && draft.savedBody === draft.body && draft.savedTitle === draft.title;
    indicator.textContent = clean
      ? '已保存 · 第 ' + draft.revision + ' 版'
      : draft.id
      ? '有未保存修改'
      : '本窗口的草稿';
    save.disabled = !!clean || !draft.title.trim() || !draft.body.trim();
  };
  name.oninput = () => {
    draft.title = name.value;
    stateLabel();
  };
  function view(mode) {
    for (const b of tabs.children) b.setAttribute('aria-pressed', String(b.dataset.action === mode));
    area.replaceChildren();
    if (mode === 'edit') {
      const editor = textbox(draft.body, '编辑产物', 120000, 15);
      editor.setAttribute('aria-label', '编辑产物内容');
      editor.spellcheck = false;
      editor.oninput = () => {
        draft.body = editor.value;
        stateLabel();
      };
      area.append(editor);
      editor.focus();
      return;
    }
    if (mode === 'preview') {
      if (['markdown', 'md'].includes(draft.format)) area.append(markdown(draft.body, copy));
      else area.append(_staticPreview(draft.body, draft.format) || viewContent(draft.body, draft.format));
      return;
    }
    const code = node('code', draft.body);
    if (typeof WorkerRichText !== 'undefined') WorkerRichText.highlight(code, draft.format);
    area.append(el('div', 'code', el('div', null, node('strong', draft.format)), el('pre', null, code)));
  }
  for (const [key, label] of [['preview', '预览'], ['code', '源码'], ['edit', '编辑']]) {
    const b = btn(label, () => view(key));
    b.dataset.action = key;
    tabs.append(b);
  }
  const footer = el(
    'div',
    'canvas-bottom',
    indicator,
    el(
      'div',
      'row',
      btn('带入对话', () => {
        if (
          !draft.body.trim() || draft.body.length > 10000 || ai.attachments.length >= 6 ||
          ai.attachments.reduce((n, f) => n + f.text.length, draft.body.length) > 10000
        ) throw new Error('请将产物和其他文字附件合计控制在 10,000 字、6 份以内。');
        ai.attachments.push({ title: draft.title, text: draft.body });
        aiFiles();
        $('ai-input').focus();
      }, 'clip'),
      save,
    ),
  );
  const resize = node('input');
  resize.type = 'range';
  resize.min = '30';
  resize.max = '51';
  resize.step = '1';
  resize.setAttribute('aria-label', '产物区宽度');
  resize.value = ai.paneSize || '40';
  resize.oninput = () => {
    desk.style.setProperty('--canvas-width', resize.value + 'vw');
    ai.paneSize = resize.value;
  };
  const controls = el('div', 'canvas-controls', tabs, resize);
  if (!embedded && ['js', 'javascript', 'html', 'htm'].includes(draft.format)) {
    controls.append(btn('运行', () => _interactive(draft), 'play'));
  }
  host.replaceChildren(header, controls, area, footer);
  view('preview');
  stateLabel();
}
