function updateQueueChip() {
  const existing = $('ai-queue');
  if (!existing) return;
  existing.dataset.count = ai.detail.queued ? String(ai.detail.queued) : '';
  existing.title = '待发列表 · ' + (ai.detail.queued || 0);
}
async function openOutbox() {
  const chat = ai.detail.chat, input = $('ai-input');
  const { items } = await direct('queued', { id: chat.id });
  if (chat.id !== ai.detail?.chat.id) return;
  ai.detail.queued = items.length;
  updateQueueChip();
  const box = el('div', 'entries');
  for (const draft of items) {
    const load = () => {
      sheet.close();
      input.value = draft.text;
      input.dataset.queued = draft.id;
      input.dataset.original = draft.text;
      input.oninput();
      input.focus();
    };
    const line = btn('', () => {
      if (!input.value.trim() || input.value === draft.text) return load();
      modal(
        '替换当前草稿',
        [note('将输入框里的文字替换为这条待发消息。'), node('pre', draft.text, 'proposal')],
        load,
        '替换',
      );
    }, 'pen');
    line.append(
      el(
        'div',
        null,
        node('strong', draft.text.slice(0, 110)),
        node('small', day(draft.created) + ' ' + time(draft.created)),
      ),
    );
    const remove = ib('从待发列表移除', async () => {
      await direct('queued', { id: chat.id, remove: draft.id });
      if (input.dataset.queued === draft.id) delete input.dataset.queued;
      await openOutbox();
    }, 'trash');
    box.append(el('div', 'queued-row', line, remove));
  }
  const parts = [note('保留最多 8 条文字消息。点击一条可带回输入框，核对发送后才从列表移除。修改文字时会保留原稿。')];
  if (items.length) parts.push(box);
  else parts.push(note('待发列表为空。'));
  if (input.value.trim()) parts.push(detailBox('当前草稿', input.value, true));
  modal(
    '待发列表 · ' + items.length,
    parts,
    input.value.trim()
      ? async () => {
        if (ai.attachments.length || ai.images.length) throw new Error('待发列表只保存文字，请先处理附件。');
        const text = input.value;
        const result = await direct('queued', { id: chat.id, text });
        ai.detail.queued = result.items.length;
        updateQueueChip();
        if (chat.draft?.trim() === text.trim()) chat.draft = '';
        if (input.value === text) {
          input.value = '';
          input.oninput();
        }
        toast('已加入待发列表。点击时钟选择草稿。');
      }
      : null,
    '将草稿加入待发列表',
  );
}
function aiTargets() {
  return ai.home.providers.filter((p) => p.enabled).flatMap((p) =>
    p.models.map((model) => ({ provider: p.id, model, label: p.name + ' · ' + model, locked: p.locked }))
  );
}
function selectedRoute() {
  const p = ai.prefs;
  if (p.room) return ai.home.rooms.find((t) => t.id === p.room)?.title || '选择讨论组';
  if (p.bot) return ai.home.bots.find((t) => t.id === p.bot)?.title || '选择角色';
  if (p.compare?.length) return p.compare.length + ' 个模型';
  return aiTargets().find((m) => m.provider === p.provider && m.model === p.model)?.label || '连接模型';
}
function aiSendReady() {
  const inFlight = ai.detail?.chat.busy;
  const send = $('ai-send');
  if (!send) return;
  send.disabled = !inFlight && !$('ai-input').value.trim();
  const hint = inFlight ? '停止生成' : '预览消息';
  send.title = hint;
  send.setAttribute('aria-label', hint);
  send.replaceChildren(icon(inFlight ? 'stop' : 'up'));
}
function aiResize() {
  const input = $('ai-input');
  if (!input) return;
  input.style.height = 'auto';
  input.style.height = Math.min(245, input.scrollHeight + 1) + 'px';
  aiSendReady();
}
function aiFiles() {
  const tags = $('ai-tags');
  if (!tags) return;
  tags.replaceChildren();
  for (const [kind, values] of [['text', ai.attachments], ['image', ai.images]]) {
    for (const item of values) {
      const pill = btn(
        '',
        () => {
          if (kind === 'text') ai.attachments = ai.attachments.filter((f) => f !== item);
          else ai.images = ai.images.filter((f) => f !== item);
          aiFiles();
        },
        null,
        'file-chip',
      );
      pill.title = '移除 ' + item.title;
      if (kind === 'image') pill.append(aiImage(item));
      else glyph(pill, 'file');
      pill.append(node('span', item.title), icon('close'));
      tags.append(pill);
    }
  }
  for (const [list, title] of [['skills', '技能'], ['memories', '记忆'], ['tools', '工具']]) {
    if (ai.prefs[list]?.length) {
      tags.append(btn(
        title + ' · ' + ai.prefs[list].length,
        () => aiContextPicker(list),
        list === 'skills' ? 'bolt' : list === 'tools' ? 'plug' : 'books',
        'file-chip',
      ));
    }
  }
  const members = ai.home.rooms.find((r) => r.id === ai.prefs.room)?.members;
  if (members) {
    for (const m of ai.home.bots.filter((b) => members.includes(b.id)).concat({ title: '全体' })) {
      tags.append(btn(
        '@' + m.title,
        () => {
          const input = $('ai-input');
          input.setRangeText('@' + m.title + ' ', input.selectionStart, input.selectionEnd, 'end');
          input.focus();
          aiResize();
        },
        null,
        'file-chip',
      ));
    }
  }
  if ($('ai-route')) {
    $('ai-route').replaceChildren(node('span', selectedRoute()), icon('down'));
    $('ai-route').setAttribute('aria-label', selectedRoute() + '，选择对话模型');
  }
}
function aiImage(item) {
  const img = node('img');
  img.alt = item.title;
  img.src = 'data:' + item.mime + ';base64,' + item.data;
  return img;
}
function _composeAI(host, value) {
  const wrap = el('div', 'direct-box');
  host.hidden = false;
  const tags = el('div', 'ai-tags');
  tags.id = 'desk-ai-tags';
  const input = textbox(
    value,
    ai.project ? '在「' + ai.project.name + '」中提问…' : ai.detail ? '继续对话…' : '你想聊些什么？',
    12000,
    2,
  );
  input.id = 'desk-ai-input';
  input.setAttribute('aria-label', '给助手的消息');
  input.oninput = () => {
    if (input.dataset.queued && input.value.trim() !== input.dataset.original) {
      delete input.dataset.queued;
      delete input.dataset.original;
    }
    rememberAiDraft();
    aiResize();
  };
  input.onkeydown = (e) => {
    if (e.isComposing || e.key !== 'Enter' || e.shiftKey || e.altKey) return;
    const enter = ai.defaults?.enter || 'desktop';
    if ((enter === 'modifier' || enter === 'desktop' && mobile.matches) && !e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    if (!ai.detail?.chat.busy) $('ai-send').click();
  };
  const start = el(
    'div',
    'direct-left',
    ib('添加文件或引用', _attachAI, 'plus'),
    ib('选择技能和工具', () => aiContextPicker('skills'), 'settings'),
  );
  if (ai.detail) {
    const queue = ib('助手待发列表', openOutbox, 'clock');
    queue.id = 'desk-ai-queue';
    start.append(queue);
    start.append(ib('保存对话草稿', async () => {
      const chat = ai.detail.chat, text = input.value;
      const saved = await direct('draft', { id: chat.id, text, expected: chat.draft || '' });
      if (ai.detail?.chat.id === chat.id) ai.detail.chat.draft = saved.draft;
      toast('草稿已保存在本机');
    }, 'save'));
  }
  if (!ai.detail) {
    const choose = ib('选择对话项目', aiProjectPicker, 'folder');
    if (ai.project) choose.setAttribute('aria-pressed', 'true');
    start.append(choose);
  }
  const route = btn('', () => _routeDialog(), null, 'direct-route');
  route.id = 'desk-ai-route';
  route.title = '更改模型、角色或讨论组';
  route.setAttribute('aria-label', '选择对话模型');
  const send = ib('预览消息', async () => {
    if (ai.detail?.chat.busy) return _stopAI();
    await previewAI();
  }, 'up');
  send.id = 'desk-ai-send';
  send.className = 'solid';
  const end = el('div', 'direct-right', route, send);
  const speech = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
  if (!embedded && speech) start.append(ib('语音输入', () => dictate(speech, input), 'mic'));
  wrap.append(tags, input, el('div', 'direct-bar', start, end));
  const hint = node('small', '发送前可检查模型、上下文和附件', 'private-label');
  host.append(wrap, hint);
  if (ai.detail) updateQueueChip();
  wrap.ondragover = (e) => {
    e.preventDefault();
    wrap.dataset.drag = 'yes';
  };
  wrap.ondragleave = () => delete wrap.dataset.drag;
  wrap.ondrop = (e) => {
    e.preventDefault();
    delete wrap.dataset.drag;
    if (e.dataTransfer.files.length) act(() => receiveFiles([...e.dataTransfer.files], false))();
  };
  input.addEventListener('paste', (e) => {
    const images = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (images.length) {
      e.preventDefault();
      act(() => receiveFiles(images, false))();
    }
  });
  aiFiles();
  aiResize();
}
function dictate(Speech, input) {
  if (ai.speech) {
    ai.speech.stop();
    return;
  }
  modal('使用浏览器语音输入', [
    note('需要麦克风权限。浏览器可能将录音交给其语音服务。识别结果只填入草稿，确认后才会发给模型。'),
  ], () => {
    const voice = new Speech();
    voice.lang = navigator.language || 'zh-CN';
    voice.onresult = (e) => {
      if (input.isConnected) {
        input.setRangeText(e.results[0][0].transcript, input.selectionStart, input.selectionEnd, 'end');
        input.oninput();
      }
    };
    voice.onend = () => {
      ai.speech = null;
    };
    voice.onerror = () => toast('未能识别语音，请检查权限或输入文字。');
    voice.start();
    ai.speech = voice;
    toast('正在听，请说话…');
  }, '开始听写');
}
function aiProjectPicker() {
  const projects = state.list?.collections.filter((p) => !p.archived) || [];
  const selectProject = select([['', '独立对话'], ...projects.map((p) => [p.id, p.name])], ai.project?.id || '');
  modal('选择项目', [
    field('本次对话所属项目', selectProject, '会附加所选项目的指令和已启用资料。'),
    btn('新建项目', () => projectEditor(), 'plus'),
  ], async () => {
    const selected = projects.find((p) => p.id === selectProject.value);
    const { provider, model } = ai.prefs;
    await _startChat({ project: selected || null, seed: $('ai-input').value, settings: { provider, model } });
  });
}
function _routeDialog(force) {
  const choices = aiTargets(), p = ai.prefs;
  const kind = select(
    [['one', '单个模型'], ['compare', '并排对比'], ['bot', '助手角色'], ['room', '讨论组']],
    force || (p.bot ? 'bot' : p.room ? 'room' : p.compare ? 'compare' : 'one'),
  );
  const body = el('div', 'form-stack'), selected = new Set();
  const active = choices.findIndex((o) => o.provider === p.provider && o.model === p.model);
  const single = select(
    choices.map((o, i) => [String(i), o.label + (o.locked ? ' · 需解锁' : '')]),
    String(Math.max(0, active)),
  );
  const bot = select(ai.home.bots.map((b) => [b.id, b.title + ' · ' + b.model]), p.bot);
  const room = select(ai.home.rooms.map((r) => [r.id, r.title]), p.room);
  const draw = () => {
    body.replaceChildren();
    selected.clear();
    if (kind.value === 'one' || kind.value === 'compare') {
      if (kind.value === 'one' && choices.length) body.append(field('模型', single));
      else if (choices.length) {
        for (const [i, r] of choices.entries()) {
          const option = boolField(
            r.label,
            (p.compare || []).some((o) => o.provider === r.provider && o.model === r.model),
          );
          if (option.input.checked) selected.add(i);
          option.input.onchange = () => {
            if (option.input.checked) selected.add(i);
            else selected.delete(i);
          };
          body.append(option.label);
        }
      }
      if (kind.value === 'compare') {
        body.prepend(note('选择 2 至 4 个模型。它们会分别收到相同消息和共享上下文，每次请求单独计费。'));
      }
      if (!choices.length) body.append(note('先连接本机模型或 API 服务。'));
      body.append(btn('模型与连接', () => {
        sheet.close();
        return _customize('models');
      }, 'plug'));
    } else {
      const group = kind.value === 'room', control = group ? room : bot;
      if (control.options.length) body.append(field(group ? '讨论组' : '选择角色', control));
      else body.append(note(group ? '先创建助手角色，再把角色加入讨论组。' : '为一个模型添加名字和角色指令。'));
      body.append(btn(group ? '管理讨论组' : '管理角色', () => {
        sheet.close();
        return _customize(group ? 'room' : 'bot');
      }, 'group'));
    }
  };
  kind.onchange = draw;
  draw();
  modal('选择回复方式', [field('接收人', kind), body], () => {
    const choice = choices[Number(single.value)];
    if (!choice) throw new Error('请先添加模型。');
    const compare = kind.value === 'compare'
      ? [...selected].map((i) => ({ provider: choices[i].provider, model: choices[i].model }))
      : undefined;
    if (compare && (compare.length < 2 || compare.length > 4)) throw new Error('请选择 2 到 4 个模型。');
    if (kind.value === 'bot' && !bot.value || kind.value === 'room' && !room.value) throw new Error('请先设置接收人。');
    Object.assign(p, {
      provider: choice.provider,
      model: choice.model,
      compare,
      bot: kind.value === 'bot' ? bot.value : '',
      room: kind.value === 'room' ? room.value : '',
    });
    ai.selection = { provider: choice.provider, model: choice.model };
    aiFiles();
  }, '使用此配置');
}
function _chatOptions() {
  const p = ai.prefs, sys = textbox(p.system, '例如，给出结论后列出依据。', 4000, 4);
  const effort = select(
    [['auto', '模型默认'], ['low', '低'], ['medium', '中'], ['high', '高'], ['max', '最高']],
    p.effort,
  );
  const temp = textbox(p.temperature ?? '', '默认', 8);
  temp.type = 'number';
  temp.min = '0';
  temp.max = '2';
  temp.step = '0.1';
  const memory = boolField('包含项目记忆', p.useProjectMemory), knowledge = boolField('引用项目知识', p.useKnowledge);
  const stream = boolField('流式显示回复', p.stream);
  const recall = boolField('按问题匹配最多 3 条个人记忆，发送前列出', p.recall);
  const history = select([['0', '不附历史'], ['8000', '最近 8,000 字'], ['24000', '最近 24,000 字'], [
    '64000',
    '最近 64,000 字',
  ], ['128000', '最近 128,000 字']], String(p.historyChars));
  const parts = [
    field('对话指令', sys),
    el('div', 'pair', field('推理强度', effort), field('温度', temp)),
    field('历史上下文', history, '只带入之前的文字，不会再次发送原图或附件。'),
    stream.label,
  ];
  const tools = boolField('根据问题推荐只读工具，每次调用仍需确认', p.autoTools);
  const skills = boolField('用 $技能名 或标签匹配技能', p.autoSkills);
  parts.push(recall.label, tools.label, skills.label);
  if (ai.project) parts.push(knowledge.label, memory.label);
  parts.push(note('推理强度由供应商实现。若当前模型不支持，请恢复默认。'));
  modal('对话设置', parts, () => {
    if (!temp.checkValidity()) throw new Error('请填写 0 到 2 之间的温度。');
    Object.assign(p, {
      system: sys.value,
      effort: effort.value,
      temperature: temp.value === '' ? undefined : Number(temp.value),
      historyChars: Number(history.value),
      stream: stream.input.checked,
      useProjectMemory: memory.input.checked,
      useKnowledge: knowledge.input.checked,
    });
    p.recall = recall.input.checked;
    p.autoTools = tools.input.checked;
    p.autoSkills = skills.input.checked;
    aiFiles();
  }, '用于后续消息');
}
async function aiContextPicker(kind) {
  const v = ai.version;
  const tools = kind === 'tools' ? (await direct('tools')).tools : [];
  if (v !== ai.version) return;
  const list = kind === 'tools'
    ? tools.map((t) => ({ id: t.name, title: t.original, description: t.server + ' · ' + t.description }))
    : ai.home[kind];
  const labels = { skills: '技能', tools: '工具', memories: '记忆' };
  const selected = new Set(ai.prefs[kind] || []);
  const tabs = el('div', 'mini-tabs');
  for (const [key, label] of Object.entries(labels)) {
    const b = btn(label, () => {
      ai.prefs[kind] = [...selected];
      aiFiles();
      return aiContextPicker(key);
    });
    b.setAttribute('aria-pressed', String(key === kind));
    tabs.append(b);
  }
  const rows = el('div', 'option-list');
  for (const r of list) {
    const option = boolField('', selected.has(r.id));
    option.input.onchange = () => {
      if (option.input.checked) selected.add(r.id);
      else selected.delete(r.id);
    };
    option.label.append(el('div', null, node('strong', r.title), node('small', r.description || '')));
    rows.append(option.label);
  }
  const tips = {
    tools: '勾选后会把工具说明交给模型。每次调用还需你核对参数并确认。',
    skills: '只会附加勾选的技能文字，不会启动其中的脚本。',
    memories: '选择你希望交给本轮模型的个人记忆，可随时取消。',
  };
  modal('上下文与工具', [
    tabs,
    note(tips[kind]),
    rows.children.length ? rows : note('从「自定义」添加内容后就能在这里选择。'),
    btn('全部取消', () => {
      selected.clear();
      for (const el of rows.querySelectorAll('input')) el.checked = false;
    }),
  ], () => {
    ai.prefs[kind] = [...selected];
    aiFiles();
  }, '应用');
}
async function receiveFiles(files, ocr) {
  const version = ai.version, images = [], text = [];
  if (files.length > 10) throw new Error('一次最多 10 个附件。');
  for (const f of files) {
    if (!ocr && /^image\/(png|jpeg|webp)$/.test(f.type)) {
      if (f.size > 4600000 || f.size <= 0) throw new Error('单张图片不能超过 4.5 MiB。');
      const data = await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result).split(',')[1]);
        r.onerror = () => reject(new Error('无法读取图片。'));
        r.readAsDataURL(f);
      });
      images.push({ title: f.name.slice(0, 160), mime: f.type, data });
    } else text.push(f);
  }
  const draft = () => {
    if (version !== ai.version) throw new Error('请在原对话中添加附件。');
  };
  draft();
  const items = text.length ? await readUploads(text, 6) : [];
  draft();
  const add = (values) => {
    draft();
    const nextImages = ai.images.concat(images), nextText = ai.attachments.concat(values);
    if (nextImages.length > 4 || nextImages.reduce((a, i) => a + i.data.length, 0) > 8 * 1024 * 1024) {
      throw new Error('每次最多 4 张图片，共 6 MiB。');
    }
    if (nextText.length > 6 || nextText.reduce((a, i) => a + i.text.length, 0) > 10000) {
      throw new Error('最多 6 份文本，共 10,000 字。长文档可以放入项目知识。');
    }
    ai.images = nextImages;
    ai.attachments = nextText;
    aiFiles();
  };
  if (items.length) return reviewUploads(items, add, '附加到消息');
  add([]);
}
function _attachAI() {
  const { box, picker } = filesPicker();
  box.querySelector('p').textContent = '图片默认附原图，请选择支持视觉的模型。文档只提取文字。';
  const ocr = boolField('图片只提取文字，不发原图（PNG 或 JPEG）', false);
  modal('附件和资料', [
    box,
    ocr.label,
    el(
      'div',
      'row',
      btn('引用记忆', () => aiContextPicker('memories'), 'books'),
      btn('提示词', _promptShelf, 'pen'),
      btn('技能与工具', () => aiContextPicker('tools'), 'bolt'),
    ),
  ], () => {
    if (!picker.files.length) throw new Error('请先选择文件。');
    return receiveFiles([...picker.files], ocr.input.checked);
  }, '添加到消息');
}
function _promptShelf() {
  const built = [['提炼重点', '请按结论、证据、仍待确认三项整理下列内容。'], [
    '改写文字',
    '在不改变事实的前提下，润色下面的文字，保留原意和语气。',
  ], ['学习一个概念', '请先说明直觉，再给出严谨定义，最后用一个例子检验我的理解。']];
  const rows = el('div', 'entries');
  const insert = (text) => {
    const input = $('ai-input');
    const value = [input.value.trim(), text].filter(Boolean).join('\n\n');
    if (value.length > 12000) throw new Error('草稿超过 12,000 字。');
    input.value = value;
    input.oninput();
    sheet.close();
    input.focus();
  };
  for (const [label, text] of built) rows.append(btn(label, () => insert(text), 'pen'));
  for (const item of ai.home.templates) {
    rows.append(btn(item.title, async () => {
      const d = await direct('libraryGet', { kind: 'template', id: item.id });
      _fillPrompt(d.item.data, insert);
    }, 'note'));
  }
  modal('提示词', [rows], null, '', '关闭');
}
async function previewAI() {
  const input = $('ai-input');
  if (!input?.value.trim()) return;
  if (!ai.prefs.provider) return _routeDialog();
  const version = ai.version, chat = ai.detail?.chat;
  const data = {
    ...ai.prefs,
    text: input.value,
    id: chat?.id,
    queued: input.dataset.queued,
    revision: chat?.revision,
    project: ai.project?.id || chat?.project || '',
    images: ai.images,
    attachments: ai.attachments,
  };
  const b = $('ai-send');
  b.disabled = true;
  try {
    const { preview: p } = await direct('preview', { data });
    if (!aiCurrent(version) || input.value !== data.text) return;
    const parts = [note('将请求 ' + p.members.length + ' 个模型，可能产生费用。')];
    for (const m of p.members) {
      parts.push(
        el(
          'div',
          'profile',
          face(m.author),
          el('div', null, node('strong', m.author + ' · ' + m.route.model), node('small', m.route.base)),
        ),
      );
      if (m.instruction) parts.push(detailBox('角色指令', m.instruction));
    }
    parts.push(detailBox('本轮消息', p.text, true));
    if (p.system) parts.push(detailBox('系统与技能指令', p.system));
    if (p.context) parts.push(..._contextPreview({ ...p.context, instructions: '' }));
    if (p.history.length) {
      parts.push(detailBox(
        '历史对话 · ' + p.history.length + ' 条',
        p.history.map((l) => (l.role === 'user' ? '我' : '助手') + '\n' + l.text).join('\n\n'),
      ));
    }
    for (const f of [...p.attachments, ...p.memories.map((m) => ({ title: m.title, text: m.body }))]) {
      parts.push(detailBox(f.title, f.text));
    }
    if (p.images.length) {
      parts.push(el('div', 'photos', ...ai.images.map(aiImage)), note('将发送 ' + p.images.length + ' 张原图。'));
    }
    if (p.toolNames.length) parts.push(note('可请求的工具 · ' + p.toolNames.join('、') + '。执行前仍会询问。'));
    modal('核对消息', parts, async () => {
      const { id } = await direct('send', { token: p.token });
      input.value = '';
      ai.drafts.delete(ai.key);
      sheet.close();
      await _readChat(id);
    }, '确认发送');
  } finally {
    if (aiCurrent(version)) aiSendReady();
  }
}
