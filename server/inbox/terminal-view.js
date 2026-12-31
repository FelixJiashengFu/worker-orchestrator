function _terminalView(t, version, report) {
  const pane = el('div', 'terminal-view'), tabs = el('div', 'mini-tabs');
  const box = el('div', 'terminal-transcript');
  const screen = node('pre', '正在读取…', 'terminal-output');
  const filter = textbox('', '搜索当前画面或聊天', 128);
  filter.type = 'search';
  filter.setAttribute('aria-label', '在终端中查找');
  const status = note('');
  const warning = el('div', 'question');
  warning.hidden = true;
  const auto = boolField('自动刷新', false);
  const open = btn('选择会话记录', selectTranscript, 'file');
  const copyButton = btn('复制', () => copy(mode === 'screen' ? raw : box.innerText), 'copy');
  const reply = btn('给助手发消息', () => _terminalReply(t.id), 'send');
  const attach = btn('传送文件', () => terminalUpload(t), 'clip');
  attach.hidden = true;
  reply.hidden = true;
  const actions = el('div', 'row', btn('终端列表', terminals, 'back'), auto.label, open, copyButton, reply);
  actions.append(attach);
  if (!embedded && t.state !== 'finished') actions.append(btn('实时画面', () => livePreview(t), 'play'));
  const hint = note('在本机运行 hc attach ' + t.id + ' 可接管终端。登录和权限请求请在原程序确认。');
  const sub = note('');
  const drafts = el(
    'div',
    'row',
    btn('另存到助手', async () => {
      const body = JSON.stringify({ messages });
      const { preview: p } = await direct('importPreview', { title: t.name, content: body });
      modal('保存对话副本', [note('保存当前可见的 ' + p.count + ' 条文字记录。历史默认不传给模型。')], async () => {
        const result = await direct('importConfirm', { token: p.token });
        sheet.close();
        return _readChat(result.id);
      }, '保存到本机');
    }, 'download'),
  );
  let raw = '', mode = 'screen', handle = null, selected = null, lastModified = -1, messages = [], running = false;
  const current = () => state.version === version && desk.open;
  const draw = () => {
    for (const tab of tabs.children) tab.setAttribute('aria-pressed', String(tab.dataset.mode === mode));
    screen.hidden = mode !== 'screen';
    box.hidden = mode !== 'chat';
    drafts.hidden = mode !== 'chat' || !messages.length;
    const q = filter.value.trim().toLowerCase();
    if (mode === 'screen') {
      const stick = screen.scrollHeight - screen.clientHeight - screen.scrollTop < 18;
      screen.textContent = q
        ? raw.split('\n').filter((l) => l.toLowerCase().includes(q)).join('\n') || '没有匹配的行'
        : raw || '屏幕为空';
      if (stick) screen.scrollTop = screen.scrollHeight;
      sub.textContent = '只读画面和最多 80 行历史记录。';
    } else {
      if (!selected) {
        box.replaceChildren(
          empty(
            '关联一个聊天文件',
            '从编程助手导出 JSON 或 JSONL，再选择这个文件。会按角色读取文字，原始工具参数不显示。',
            [btn('选择文件', selectTranscript, 'file')],
            'chat',
          ),
        );
        sub.textContent = '只读取你选择的文件，不自动搜索本机的其他聊天。';
        return;
      }
      sub.textContent = selected.name + ' · ' + messages.length + ' 条最近消息' +
        (handle ? ' · 开启自动刷新后跟随原文件' : ' · 单次读取');
      const stick = box.scrollHeight - box.scrollTop - box.clientHeight < 48, top = box.scrollTop;
      box.replaceChildren();
      for (const m of messages) {
        if (q && !m.text.toLowerCase().includes(q)) continue;
        const line = el('div', m.role === 'user' ? 'outgoing' : 'answer');
        if (m.role === 'assistant') {
          line.append(el('div', 'speaker', face(m.author), node('strong', m.author), node('time', time(m.time))));
        }
        line.append(
          m.role === 'assistant' ? markdown(m.text, copy) : node('div', m.text),
          el('div', 'line-actions', ib('复制该条', () => copy(m.text), 'copy')),
        );
        box.append(line);
      }
      if (!box.children.length) box.append(note('没有匹配的消息。'));
      box.scrollTop = stick ? box.scrollHeight : top;
    }
  };
  async function read(file) {
    if (!file.size || file.size > 8000000) throw new Error('请选择 8 MB 以内的对话记录。');
    const parsed = await direct('transcript', { content: await file.text() });
    if (!current()) return;
    selected = file;
    lastModified = file.lastModified;
    messages = parsed.messages;
  }
  async function selectTranscript() {
    if (globalThis.showOpenFilePicker && !embedded) {
      try {
        const [picked] = await globalThis.showOpenFilePicker({
          multiple: false,
          types: [{ description: '聊天记录', accept: { 'application/json': ['.json', '.jsonl', '.ndjson'] } }],
        });
        await read(await picked.getFile());
        handle = picked;
        mode = 'chat';
        draw();
        return;
      } catch (e) {
        if (e.name === 'AbortError') return;
        if (e.name !== 'SecurityError') throw e;
      }
    }
    const control = node('input');
    control.type = 'file';
    control.accept = '.json,.jsonl,.ndjson';
    modal('选择会话记录', [field('本机文件', control, '仅读取你选择的文件。')], async () => {
      const file = control.files[0];
      if (!file) throw new Error('请先选择记录文件。');
      await read(file);
      mode = 'chat';
      handle = null;
      draw();
    }, '读取文字');
  }
  for (const [id, caption] of [['screen', '终端'], ['chat', '对话']]) {
    const b = btn(caption, () => {
      mode = id;
      draw();
    });
    b.dataset.mode = id;
    tabs.append(b);
  }
  filter.oninput = draw;
  async function poll() {
    if (running || !current() || document.hidden) return;
    running = true;
    try {
      if (mode === 'chat' && handle) {
        const file = await handle.getFile();
        if (lastModified !== file.lastModified) await read(file);
      }
      const data = await request('screen', { terminal: t.id });
      if (!current()) return;
      raw = data.text || '';
      state.screenText = raw;
      reply.hidden = !data.canReply;
      attach.hidden = embedded || !data.canReply;
      const phase = statusNames[data.status] || data.status || statusNames[t.state];
      status.textContent = phase + ' · ' + time(Date.now()) + ' 更新 · ' + (data.canReply ? '可回复' : '只读') +
        (data.truncated ? ' · 内容已截取' : '');
      warning.hidden = !['blocked', 'error'].includes(data.status);
      if (!warning.hidden) {
        warning.textContent =
          (({ permission: '等待授权', auth: '等待登录', question: '等待回答' })[data.reason] || phase) +
          (data.message ? ' · ' + data.message : '');
      }
      draw();
    } catch (e) {
      auto.input.checked = false;
      status.textContent = e.message;
    } finally {
      running = false;
    }
  }
  const relatives = (state.devices || []).filter((r) => r.id === t.parent || r.parent === t.id);
  const related = el('div', 'row');
  for (const target of relatives) {
    related.append(
      btn(
        (t.parent === target.id ? '上级' : '子终端') + ' · ' + target.name,
        () => _openRelatedTerminal(target),
        'branch',
      ),
    );
  }
  if (t.steps?.length) {
    related.append(detailBox(
      '其他任务 · ' + t.steps.length,
      t.steps.map((s) => [s.app, s.title, s.state].filter(Boolean).join(' · ')).join('\n'),
    ));
  }
  related.hidden = !related.children.length;
  pane.append(
    actions,
    related,
    tabs,
    sub,
    filter,
    warning,
    screen,
    box,
    drafts,
    status,
    t.state !== 'finished' ? hint : node('span'),
  );
  $('body').replaceChildren(pane);
  $('actions').replaceChildren(ib('刷新屏幕', poll, 'refresh'));
  state.screenTick = () => {
    if (auto.input.checked && !sheet.open) void poll();
  };
  draw();
  poll().catch(report);
}

let terminalAssets;
async function loadTerminal() {
  if (!terminalAssets) {
    terminalAssets = Promise.all(['css', 'js'].map((type) =>
      new Promise((resolve, reject) => {
        const item = node(type === 'css' ? 'link' : 'script');
        if (type === 'css') {
          item.rel = 'stylesheet';
          item.href = '/assets/xterm.css';
        } else item.src = '/assets/xterm.js';
        item.onload = resolve;
        item.onerror = () => reject(new Error('无法加载本机终端组件。'));
        document.head.append(item);
      })
    )).catch((e) => {
      terminalAssets = null;
      throw e;
    });
  }
  await terminalAssets;
}
function livePreview(t) {
  const info = note(
    '将用只读方式打开本机终端 ' + t.id +
      '。实时画面会原样显示终端内容，可能包含敏感信息。请先确认周围环境，关闭即断开。',
  );
  modal('查看实时画面', [info], async () => {
    await loadTerminal();
    const { id } = await request('terminalView', { mode: 'open', terminal: t.id });
    const frame = el('div', 'tty-window'), status = note('正在同步…');
    const output = new globalThis.Terminal({
      disableStdin: true,
      scrollback: 800,
      screenReaderMode: false,
      cursorBlink: false,
      allowProposedApi: false,
      fontFamily: 'Menlo,Consolas,monospace',
      fontSize: 13,
      theme: { background: '#211f1d', foreground: '#f2f0e9' },
      linkHandler: { activate: () => {} },
    });
    for (const code of [8, 52]) output.parser.registerOscHandler(code, () => true);
    const controls = el(
      'div',
      'row',
      btn('缩小', () => {
        output.options.fontSize = Math.max(8, output.options.fontSize - 1);
      }, 'down'),
      btn('放大', () => {
        output.options.fontSize = Math.min(24, output.options.fontSize + 1);
      }, 'up'),
      btn('回到最新', () => output.scrollToBottom(), 'clock'),
      status,
    );
    modal('只读实况 · ' + t.id, [controls, frame], null, '', '断开并关闭');
    let closed = false;
    const stop = () => {
      if (closed) return;
      closed = true;
      output.dispose();
      request('terminalView', { mode: 'close', id }).catch(() => {});
    };
    sheet.addEventListener('close', stop, { once: true });
    output.open(frame);
    const read = async () => {
      try {
        while (!closed && frame.isConnected) {
          const result = await request('terminalView', { mode: 'read', id });
          if (closed || !frame.isConnected) return;
          for (const paint of result.paints) {
            if (paint.bytes) output.write(Uint8Array.from(atob(paint.bytes), (c) => c.charCodeAt(0)));
            else output.resize(paint.cols, paint.rows);
          }
          status.textContent = output.cols + ' × ' + output.rows + ' · ' + (result.ended ? '连接已结束' : '实时');
          if (result.ended) return;
        }
      } catch (e) {
        status.textContent = e.message;
      } finally {
        if (!frame.isConnected) stop();
      }
    };
    void read();
    return false;
  }, '打开只读实况');
}

function terminalUpload(t) {
  const file = node('input');
  file.type = 'file';
  file.accept = '.md,.txt,.csv,.tsv,.json,.pdf,.docx,.pptx,.xlsx,.png,.jpg,.jpeg,.webp';
  modal('传送到 ' + t.name, [
    field('选择文件或照片', file, '最多 6 MiB。将按原文件传输，请自行检查照片定位和文档中的私密信息。'),
  ], async () => {
    const f = file.files[0];
    if (!f?.size || f.size > 6 * 1024 * 1024) throw new Error('请选择 6 MiB 内的非空文件。');
    const data = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result.split(',')[1]);
      r.onerror = () => reject(new Error('无法读取该文件。'));
      r.readAsDataURL(f);
    });
    const { preview: p } = await post(
      { action: 'terminalPreview', terminal: t.id, file: { name: f.name, data } },
      '/api/inbox/attachment',
    );
    modal('核对文件传输', [
      note(p.name + ' · ' + p.bytes.toLocaleString() + ' 字节'),
      note('将保存到本机 ' + t.id + ' 的附件目录，程序可以读取该文件。不会自动执行文件或发送提问。'),
    ], async () => {
      const result = await request('terminalConfirm', { token: p.token });
      modal(
        '文件已传送',
        [
          note(result.message),
          node('pre', result.path, 'proposal'),
          btn('复制文件路径', () => copy(result.path), 'copy'),
        ],
        null,
        '',
        '关闭',
      );
      return false;
    }, '确认传输');
    return false;
  }, '检查附件');
}
