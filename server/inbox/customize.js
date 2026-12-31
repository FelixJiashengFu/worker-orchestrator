const aiKinds = {
  bot: '助手角色',
  room: '讨论组',
  skill: '技能',
  memory: '记忆',
  template: '提示词',
  artifact: '产物',
  snippet: '摘录',
  routine: '例行任务',
  models: '模型与连接',
  tools: 'MCP 与工具',
  usage: '用量统计',
};
const aiIcons = {
  bot: 'chat',
  room: 'group',
  skill: 'bolt',
  memory: 'books',
  template: 'text',
  artifact: 'art',
  snippet: 'bookmark',
  routine: 'clock',
  models: 'plug',
  tools: 'settings',
  usage: 'today',
};
const aiHelp = {
  bot: '为角色指定回复方式和模型。可以单独提问，或加入讨论组。',
  room: '用 @ 点名，或者让多名成员对同一个问题分别作答。',
  skill: '加载 SKILL.md 和自定义技能。只有对话中选择过的技能才会交给模型。',
  memory: '把需要长期保留的信息记在这里。通过输入框选择哪些内容可以带入对话。',
  template: '将常用提问保存为模板。双花括号内的变量将在使用时填写。',
  artifact: '保存和预览文稿、代码、图表和网页。所有内容都留在当前设备。',
  snippet: '从消息或网页整理摘录。本机可查找全文。',
  routine: '按日期和频率安排工作。到期后在这里检查并发出草稿。',
  models: '连接本机推理服务或云端 API。可在同一对话中切换模型。',
  tools: '先查看可用工具及参数，再确认执行。工具输出不会自动交给模型。',
  usage: '只统计助手直接发出的请求。工人任务的用量在「今天」里查看。',
};
function providerEditor(old, source = old?.source || 'ollama') {
  const catalog = ai.home.presets;
  const selectPreset = select(Object.entries(catalog).map(([id, v]) => [id, v.label]), source);
  const protocol = select([['chat', 'Chat Completions'], ['responses', 'Responses API'], [
    'anthropic',
    'Anthropic Messages',
  ], ['gemini', 'Gemini']], old?.protocol || catalog[source].protocol);
  const name = textbox(old?.name || catalog[source].label, '服务名称', 70);
  const base = textbox(old?.base || catalog[source].base, 'https://…/v1', 512);
  const models = textbox(
    old?.models.join('\n') || (source === 'mlx' ? 'default_model' : ''),
    '每行一个模型 ID，或稍后获取列表',
    16000,
    3,
  );
  const limit = textbox(old?.output || 4096, '例如 4096', 5);
  limit.type = 'number';
  limit.min = '32';
  limit.max = '65536';
  const key = textbox('', old?.hasKey || old?.protected ? '留空保留当前凭据' : '本机服务一般可留空', 2048);
  key.type = 'password';
  key.autocomplete = 'new-password';
  const pass = textbox('', '至少 10 位。忘记后需重新输入密钥', 1024);
  pass.type = 'password';
  pass.autocomplete = 'new-password';
  const enabled = boolField('启用此服务', old?.enabled !== false);
  const persist = boolField('使用本机口令加密保存新密钥', false);
  const forget = boolField('移除之前输入的密钥', false);
  const lock = field('本机解锁口令', pass);
  lock.hidden = true;
  persist.input.onchange = () => lock.hidden = !persist.input.checked;
  const hint = note('');
  const help = () => {
    const item = catalog[selectPreset.value];
    hint.textContent = old && base.value !== old.base
      ? '切换地址会丢弃旧密钥，请确认地址可信，并重新输入密钥。'
      : item.key && base.value === item.base
      ? '也可在启动前设置 ' + item.key + '。密钥不会被填回输入框。'
      : '只连接你信任的服务。本机地址可用 HTTP，其他地址需要 HTTPS。';
  };
  selectPreset.onchange = () => {
    const preset = catalog[selectPreset.value];
    base.value = preset.base;
    protocol.value = preset.protocol;
    name.value = preset.label;
    key.value = '';
    models.value = selectPreset.value === 'mlx' ? 'default_model' : '';
    help();
  };
  base.oninput = help;
  help();
  const parts = [
    el('div', 'pair', field('服务类型', selectPreset), field('显示名称', name)),
    field('API 根地址', base),
    hint,
    el('div', 'model-row', field('协议', protocol), field('输出上限', limit)),
    field('模型 ID', models, '可先留空，保存服务后点「获取模型」。'),
    field('API 密钥', key, '默认仅在当前服务进程中保留。'),
    persist.label,
    lock,
    old ? forget.label : null,
    enabled.label,
  ].filter(Boolean);
  if (old) {
    parts.push(btn(
      '移除服务',
      () =>
        modal('移除模型服务', [note('将删除此配置和保存的密钥，既有对话与用量会保留。')], async () => {
          await direct('providerDelete', { id: old.id, revision: old.revision });
          await _customize('models');
        }, '移除'),
      'trash',
      'danger',
    ));
  }
  modal(old ? '编辑服务' : '添加模型服务', parts, async () => {
    if (persist.input.checked && (!key.value || !pass.value)) throw new Error('请填写新密钥和本机解锁口令。');
    const { provider } = await direct('providerSave', {
      data: {
        id: old?.id,
        revision: old?.revision,
        source: selectPreset.value,
        name: name.value.trim(),
        base: base.value.trim(),
        protocol: protocol.value,
        models: models.value.split(/[,，\n]/).map((s) => s.trim()).filter(Boolean),
        output: Number(limit.value),
        enabled: enabled.input.checked,
        key: key.value || undefined,
        password: persist.input.checked ? pass.value : undefined,
        forget: forget.input.checked,
      },
    });
    key.value = pass.value = '';
    await _customize('models');
    toast(provider.models.length ? '已保存，可开始对话' : '已保存，点击「获取模型」读取服务目录。');
  }, '保存服务');
}
async function modelDiscovery(p) {
  const data = await direct('providerProbe', { id: p.id, revision: p.revision });
  const search = textbox('', '筛选模型名称', 120);
  const values = new Set(p.models);
  const choices = el('div', 'option-list');
  const show = () => {
    choices.replaceChildren();
    for (
      const id of [...new Set([...data.models, ...p.models])].filter((id) =>
        id.toLowerCase().includes(search.value.toLowerCase())
      )
    ) {
      const o = boolField(id, values.has(id));
      o.input.onchange = () => {
        if (o.input.checked) values.add(id);
        else values.delete(id);
      };
      choices.append(o.label);
    }
  };
  search.oninput = show;
  show();
  modal(p.name + ' · 模型目录', [
    field('搜索模型', search),
    note('服务报告 ' + data.models.length + ' 个模型。选择需要的模型，或在设置中手填。'),
    choices,
  ], async () => {
    await direct('providerSave', {
      data: {
        id: p.id,
        revision: p.revision,
        name: p.name,
        base: p.base,
        protocol: p.protocol,
        output: p.output,
        enabled: p.enabled,
        source: p.source,
        models: [...values],
      },
    });
    await _customize('models');
  }, '保存选择');
}
function unlockProvider(p) {
  const pass = textbox('', '输入本机解锁口令', 1024);
  pass.type = 'password';
  pass.autocomplete = 'off';
  modal('解锁 ' + p.name, [field('本机解锁口令', pass)], async () => {
    await direct('providerUnlock', { id: p.id, revision: p.revision, password: pass.value });
    pass.value = '';
    await _customize('models');
  }, '解锁');
}
function localCard(host, initial) {
  const card = el('div', 'local-card');
  host.append(card);
  let phase = initial.phase;
  const stop = async () => {
    await direct('local', { mode: 'stop' });
    if (ai.selection?.provider === 'wo-inference') ai.selection = null;
    await _customize('models');
  };
  const begin = (m) =>
    modal(m.installed ? '启动本机模型' : '下载到本机并启动', [
      node('strong', m.label + ' · ' + (m.size / 1e9).toFixed(2) + ' GB'),
      note(
        m.installed
          ? '将重新校验本机文件。'
          : '将从 Hugging Face 下载到本机模型目录。请预留足够的存储和内存，网络可能按流量收费。',
      ),
      note(
        '模型文件来自 ' + m.source +
          '，采用 Apache 2.0 许可。仅支持文字，回答可能有误。关闭服务时会卸载模型，保留下载文件。',
      ),
      detailBox('文件与 SHA-256 校验值', [m.file, m.version, m.sha256].join('\n')),
    ], async () => {
      await direct('local', { mode: m.installed ? 'start' : 'download', id: m.id, sha256: m.sha256 });
      await _customize('models');
    }, m.installed ? '启动' : '确认下载并启动');
  const draw = (status) => {
    const name = {
      off: '未加载',
      downloading: '正在下载',
      checking: '校验文件',
      starting: '加载模型',
      ready: '已就绪',
      stopping: '正在停止',
    }[status.phase];
    const ready = status.phase === 'ready';
    card.replaceChildren(el('div', 'sect-head', node('h3', '内置本机推理'), badge(name, ready ? 'done' : 'other')));
    if (status.issue) card.append(node('p', status.issue, 'error'));
    if (status.phase === 'off') {
      card.append(note('无需 API 密钥。下载一次后可离线处理文字，模型只在你启动后占用内存。'));
      for (const m of status.models) {
        card.append(
          el(
            'div',
            'local-choice',
            el(
              'div',
              null,
              node('strong', m.label),
              node(
                'small',
                (m.size / 1e9).toFixed(2) + ' GB · ' +
                  (m.installed ? '已下载' : m.id === 'qwen3-4b' ? '长文与写作' : '轻量体验'),
              ),
            ),
            btn(m.installed ? '启动模型' : '下载模型', () => begin(m), m.installed ? 'play' : 'download'),
          ),
        );
      }
      return;
    }
    const model = status.models.find((m) => m.id === status.model);
    if (!model) return;
    const buttons = el('div', 'row');
    if (ready) {
      buttons.append(btn(
        '开始对话',
        () => {
          ai.selection = { provider: 'wo-inference', model: model.id };
          return _startChat({ settings: ai.selection });
        },
        'chat',
        'primary',
      ));
    }
    if (status.phase !== 'stopping') {
      buttons.append(
        btn(
          ready ? '停止模型' : '取消',
          () =>
            ready
              ? modal('停止本机推理', [note('正在生成的回复会中断，模型文件仍保存在本机。')], stop, '停止')
              : stop(),
          'stop',
        ),
      );
    }
    card.append(el('div', 'local-choice', node('strong', model.label), buttons));
    if (ready) return;
    if (['downloading', 'checking'].includes(status.phase)) {
      const bar = node('progress');
      bar.max = model.size;
      bar.value = status.bytes;
      bar.setAttribute('aria-label', name);
      card.append(bar, note(Math.floor(status.bytes / 1e6) + ' / ' + Math.ceil(model.size / 1e6) + ' MB'));
    }
    phase = status.phase;
    setTimeout(async () => {
      if (!card.isConnected) return;
      try {
        const s = await direct('local', { mode: 'status' });
        if (!card.isConnected) return;
        if (phase !== s.phase && ['ready', 'off'].includes(s.phase)) return await _customize('models');
        draw(s);
      } catch (e) {
        if (card.isConnected) problem(e);
      }
    }, 650);
  };
  draw(initial);
}
function providerList(content) {
  const info = ai.home;
  if (info.local?.available) localCard(content, info.local);
  if (!info.standalone) content.append(note('在独立窗口中添加或解锁模型服务。'));
  if (info.standalone) {
    const types = el('div', 'provider-presets');
    for (
      const [id, text] of [
        ['ollama', '本机模型'],
        ['openai', 'OpenAI'],
        ['anthropic', 'Anthropic'],
        ['gemini', 'Gemini'],
        ['deepseek', 'DeepSeek'],
        ['custom', '自定义'],
      ]
    ) {
      types.append(btn(text, () => providerEditor(null, id), id === 'ollama' ? 'terminal' : 'plus'));
    }
    content.append(types);
  }
  for (const p of info.providers) {
    if (p.source === 'inference' && info.local) continue;
    const status = !p.enabled
      ? '未启用'
      : p.locked
      ? '已锁定'
      : p.environment
      ? '环境密钥'
      : p.hasKey
      ? (p.protected ? '已解锁' : '仅本次')
      : '未设置密钥';
    const header = el('div', 'sect-head', node('h3', p.name), badge(status, 'other'));
    const tags = el('div', 'row');
    for (const model of p.models) {
      const b = btn(model, () => _startChat({ settings: { provider: p.id, model } }), 'chat');
      b.disabled = !p.enabled || p.locked;
      tags.append(b);
    }
    const actions = el('div', 'row');
    if (info.standalone) {
      actions.append(btn('编辑', () => providerEditor(p), 'edit'));
      if (p.locked) actions.append(btn('解锁', () => unlockProvider(p), 'play'));
      else {
        actions.append(btn('获取模型', () => modelDiscovery(p), 'refresh'));
        if (p.hasKey && !p.environment) {
          actions.append(btn(p.protected ? '锁定' : '清除本次密钥', async () => {
            await direct('providerLock', { id: p.id, revision: p.revision });
            await _customize('models');
          }, 'close'));
        }
      }
    }
    content.append(el('div', 'source-row', header, note(p.base + ' · ' + p.protocol), tags, actions));
  }
  if (!info.providers.length && !info.local?.available) {
    content.append(
      empty(
        '连接你的第一个模型',
        '已运行 Ollama、LM Studio 或 MLX 时可直接连接回环地址。也能使用自己选择的云端服务。',
        [],
        'plug',
      ),
    );
  }
}
function _fillPrompt(data, callback) {
  const keys = [...new Set([...data.body.matchAll(/\{\{([^{}\n]{1,60})\}\}/g)].map((m) => m[1]))];
  if (keys.length > 16) throw new Error('模板最多 16 个变量。');
  if (!keys.length) return callback(data.body);
  const boxes = new Map(keys.map((k) => [k, textbox('', k, 1200)]));
  modal('填写模板', [node('pre', data.body, 'proposal'), ...keys.map((k) => field(k, boxes.get(k)))], () => {
    const filled = data.body.replace(/\{\{([^{}\n]{1,60})\}\}/g, (_, k) => {
      const value = boxes.get(k).value.trim();
      if (!value) throw new Error('请填写 ' + k);
      return value;
    });
    if (filled.length > 12000) throw new Error('填入后超过 12,000 字。');
    return callback(filled);
  }, '带入草稿');
}
function _previewDirect(data, record) {
  const { title, body, format } = data;
  const view = el('div', 'file-preview', _staticPreview(body, format) || viewContent(body, format));
  const tools = el(
    'div',
    'row',
    btn('复制', () => copy(body), 'copy'),
    btn('源码', () => {
      view.replaceChildren(node('pre', body, 'source'));
    }, 'file'),
    btn(record ? '编辑' : '保存为产物', () => _resourceEditor('artifact', record, data), 'art'),
  );
  if (record) tools.append(btn('版本历史', () => _versions(record), 'clock'));
  if (!embedded && ['html', 'htm', 'js', 'javascript'].includes(format.toLowerCase())) {
    tools.append(btn('交互预览', () => _interactive(data), 'play'));
  }
  if (!embedded) {
    tools.append(btn('导出', () => saveText(title, body, format === 'markdown' ? 'md' : 'txt'), 'download'));
  }
  if (ai.project && !ai.project.archived) {
    tools.append(btn('加入项目知识', async () => {
      const { project } = await request('projectDetail', { projectId: ai.project.id });
      itemEditor(project, 'knowledge', { title, text: body.slice(0, 100000) });
    }, 'books'));
  }
  modal(title, [tools, view], null, '', '关闭');
}
const dateFieldValue = (at) => {
  const date = new Date(at);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
function _resourceEditor(kind, record, initial = {}) {
  const d = record?.data || initial;
  const cap = ({ memory: 4000, skill: 32000, bot: 5000, room: 4000, snippet: 16000, artifact: 120000 })[kind] || 8000;
  const title = textbox(d.title, '名称', kind === 'bot' ? 32 : 100),
    body = textbox(d.body?.slice(0, cap), kind === 'template' ? '输入 {{主题}} 等变量' : '输入正文或行为说明', cap, 6);
  const description = textbox(d.description, '一句话说明用途', 800, 2),
    tags = textbox(d.tags?.join('，'), '用逗号分隔标签', 340);
  const enabled = boolField('启用', d.enabled !== false), pinned = boolField('置顶', d.pinned);
  const parts = [field('名称', title)];
  const data = {};
  let extras = () => {};
  if (kind === 'bot') {
    const routes = aiTargets();
    const route = select(
      routes.map((r, i) => [String(i), r.label]),
      String(Math.max(0, routes.findIndex((r) => r.provider === d.provider && r.model === d.model))),
    );
    parts.push(field('回复模型', route));
    extras = () => {
      const r = routes[Number(route.value)];
      if (!r) throw new Error('请先连接模型。');
      data.provider = r.provider;
      data.model = r.model;
    };
  }
  if (kind === 'room') {
    const picked = new Set(d.members || []);
    const list = el('div', 'option-list');
    for (const b of ai.home.bots) {
      const o = boolField(b.title + ' · ' + b.model, picked.has(b.id));
      o.input.onchange = () => {
        if (o.input.checked) picked.add(b.id);
        else picked.delete(b.id);
      };
      list.append(o.label);
    }
    parts.push(note(list.children.length ? '选择最多 6 位成员。' : '请先设置至少一位助手角色。'), list);
    extras = () => {
      data.members = [...picked];
    };
  }
  if (kind === 'artifact') {
    const fmt = textbox(d.format || 'markdown', 'markdown、csv、json、html、svg…', 30);
    parts.push(field('格式', fmt));
    extras = () => {
      data.format = fmt.value.trim().toLowerCase();
    };
  }
  if (kind === 'routine') {
    const when = textbox(dateFieldValue(d.due || Date.now() + 3600000), '', 32);
    when.type = 'datetime-local';
    const repeat = select(
      [['0', '仅一次'], ['3600000', '每小时'], ['86400000', '每天'], ['604800000', '每周']],
      String(d.interval || 0),
    );
    const project = select([
      ['', '独立对话'],
      ...state.list.collections.filter((p) => !p.archived).map((p) => [p.id, p.name]),
    ], d.project);
    parts.push(el('div', 'pair', field('到期时间', when), field('重复', repeat)), field('项目', project));
    extras = () => {
      data.due = new Date(when.value).getTime();
      data.interval = Number(repeat.value);
      data.project = project.value;
    };
  }
  if (kind === 'skill') {
    const picker = node('input');
    picker.type = 'file';
    picker.accept = '.md,.txt';
    picker.onchange = act(async () => {
      const file = picker.files[0];
      if (!file) return;
      const text = await documentText(file);
      if (text.length > cap) throw new Error('技能超过 32,000 字。');
      body.value = text;
      title.value = text.match(/^name:\s*(.+)$/m)?.[1] || file.name;
      description.value = text.match(/^description:\s*(.+)$/m)?.[1] || '';
    });
    parts.push(field('从文件导入（可选）', picker, '只保存文字，不执行附带的文件。'));
  }
  parts.push(
    field(
      ['bot', 'room'].includes(kind) ? '回复指令' : '正文',
      body,
      d.body?.length > cap ? '内容已截取，请核对。' : '最多 ' + cap.toLocaleString() + ' 字。',
    ),
    field('简介', description),
    field('标签', tags),
    el('div', 'row', enabled.label, pinned.label),
  );
  if (record && !record.builtin) {
    parts.push(btn(
      '移除此条内容',
      () =>
        modal('确认移除', [note('将移除「' + d.title + '」，已发送的消息不受影响。')], async () => {
          await direct('libraryDelete', { id: record.id, revision: record.revision, kind });
          await reloadLibrary(kind);
        }, '移除'),
      'trash',
      'danger',
    ));
  }
  modal((record ? '编辑' : '新增') + aiKinds[kind], parts, async () => {
    extras();
    Object.assign(data, {
      title: title.value.trim(),
      body: body.value,
      description: description.value,
      tags: tags.value.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
      pinned: pinned.input.checked,
      enabled: enabled.input.checked,
    });
    await direct('librarySave', { kind, id: record?.id, revision: record?.revision, data });
    await reloadLibrary(kind);
    toast('已保存到本机');
  });
}
async function reloadLibrary(kind) {
  if (ai.view === 'library' && ai.shelf === kind) await _customize(kind);
  else await aiHome();
}
function resourceRow(kind, entry) {
  const d = entry.data;
  const section = el('article', 'source-row');
  const head = el('div', 'sect-head', node('h3', d.title));
  if (d.pinned) glyph(head, 'pin');
  if (!d.enabled) head.append(badge('已停用', 'other'));
  if (d.due) head.append(badge(new Date(d.due).toLocaleString('zh-CN'), d.due <= Date.now() ? 'attention' : 'other'));
  const preview = node('p', d.description || entry.preview || d.model, 'truncate-note');
  const actions = el('div', 'row');
  const lookup = async () => (await direct('libraryGet', { kind, id: entry.id })).item;
  if (kind === 'bot' || kind === 'room') {
    if (d.enabled) actions.append(btn('对话', () => _startChat({ settings: { [kind]: entry.id } }), 'chat'));
  } else if (kind === 'template' || kind === 'routine' || kind === 'snippet') {
    actions.append(btn('使用', async () => {
      const value = (await lookup()).data;
      return _fillPrompt(
        value,
        (seed) => _startChat({ project: state.list.collections.find((p) => p.id === value.project), seed }),
      );
    }, 'pen'));
    if (kind === 'routine' && d.enabled) {
      actions.append(btn(d.interval ? '推进到下一次' : '标记完成', async () => {
        await direct('routineNext', { kind, id: entry.id, revision: entry.revision });
        await _customize(kind);
      }, 'check'));
    }
  }
  actions.append(btn('查看', async () => {
    const r = await lookup();
    if (kind === 'artifact') return _previewDirect(r.data, r);
    modal(
      r.data.title,
      [
        note(r.data.description),
        node('pre', r.data.body, 'proposal'),
        btn('复制', () => copy(r.data.body), 'copy'),
      ],
      null,
      '',
      '关闭',
    );
  }, 'file'));
  if (entry.builtin) {
    actions.append(btn('复制为自定义技能', async () => _resourceEditor(kind, null, (await lookup()).data), 'copy'));
  } else actions.append(btn('编辑', async () => _resourceEditor(kind, await lookup()), 'edit'));
  section.append(head, preview);
  if (d.tags.length) section.append(node('small', d.tags.join('  ·  ')));
  section.append(actions);
  return section;
}
async function aiRecords(kind, content, version) {
  const search = textbox('', '搜索标题、标签和正文', 160);
  search.type = 'search';
  search.setAttribute('aria-label', '搜索' + aiKinds[kind]);
  const rows = el('div', 'catalog'), pagination = el('div', 'row');
  content.append(search, rows, pagination);
  let serial = 0, timer;
  const draw = async (offset = 0) => {
    const k = ++serial;
    const data = await direct('libraryList', { kind, query: search.value.trim(), offset });
    if (!aiCurrent(version) || serial !== k) return;
    rows.replaceChildren(...data.items.map((r) => resourceRow(kind, r)));
    if (!data.total) {
      rows.append(
        empty(search.value ? '没有匹配项' : '还没有' + aiKinds[kind], aiHelp[kind], [
          btn('新增' + aiKinds[kind], () => _resourceEditor(kind), 'plus'),
        ], aiIcons[kind]),
      );
    }
    pagination.replaceChildren();
    if (offset) pagination.append(btn('上一页', () => draw(offset - 32), 'back'));
    if (offset + 32 < data.total) pagination.append(btn('下一页', () => draw(offset + 32), 'next'));
  };
  search.oninput = () => {
    clearTimeout(timer);
    timer = setTimeout(() => draw().catch(problem), 180);
  };
  await draw();
}
function _confirmTool(p, insert) {
  modal('确认工具调用', [
    note('服务 · ' + p.server + (p.origin ? ' · ' + p.origin : '')),
    sectionHeading(p.name),
    node('pre', JSON.stringify(p.args, null, 2), 'proposal'),
    ...(p.workspace ? [note(p.workspace.repo + ' · ' + p.workspace.base)] : []),
    ...(p.workspace?.branch
      ? [
        note('确认后只在新分支 ' + p.workspace.branch + ' 上提交变更，保留你当前的文件、分支与暂存区。'),
        detailBox('原始文件', p.workspace.before || '（将新建文件）'),
        detailBox('修改后', p.workspace.after, true),
      ]
      : []),
    note('工具可能访问本机文件或外部服务。请核对参数，只对你信任的服务授权本次调用。'),
  ], async () => {
    const result = await direct('toolConfirm', { token: p.token });
    const buttons = el(
      'div',
      'row',
      btn('复制', () => copy(result.text), 'copy'),
      btn('保存摘录', () => _resourceEditor('snippet', null, { title: result.name, body: result.text }), 'note'),
    );
    if (insert) buttons.append(btn('附到下一轮', () => insert(result), 'clip', 'primary'));
    modal('工具结果', [buttons, node('pre', result.text, 'proposal')], null, '', '关闭');
    return false;
  }, '仅执行这一次');
}
async function toolList(content, v) {
  const data = await direct('tools');
  if (!aiCurrent(v)) return;
  content.append(sectionHeading('已配置的 MCP 服务'));
  if (!data.servers.length) {
    content.append(
      note(
        '可在调度器数据目录的 assistant-mcp.json 内添加受信任的 stdio 或 Streamable HTTP 服务。连接前不会启动程序或访问服务器。',
      ),
    );
  }
  for (const s of data.servers) {
    const connect = btn(
      s.ready ? '重新连接' : '连接',
      () =>
        modal(
          s.origin ? '连接 MCP 服务' : '启动本机服务',
          [note(
            s.origin
              ? '从 ' + s.origin + ' 获取工具列表。请确认这是你信任的服务器。'
              : '将运行配置文件中的 ' + s.id + ' 并读取工具目录。请先检查程序和参数。',
          )],
          async () => {
            await direct('discover', { id: s.id });
            await _customize('tools');
          },
          '确认连接',
        ),
      'plug',
    );
    connect.disabled = !ai.home.standalone;
    content.append(el('div', 'sect-head', node('strong', s.id), connect));
  }
  content.append(sectionHeading('可用工具', data.tools.length + ' 项'));
  for (const tool of data.tools) {
    const open = btn('查看与运行', () => {
      const sample = Object.fromEntries(
        Object.entries(tool.schema?.properties || {}).map((
          [k, v],
        ) => [k, v.type === 'integer' ? 0 : v.type === 'array' ? [] : v.type === 'boolean' ? false : '']),
      );
      const args = textbox(JSON.stringify(sample, null, 2), 'JSON 参数', 24000, 5);
      const project = select([
        ['', '选择项目'],
        ...state.list.collections.filter((p) => !p.archived).map((p) => [p.id, p.name]),
      ], '');
      const parts = [
        note(tool.description),
        detailBox('参数结构', JSON.stringify(tool.schema, null, 2)),
        field('调用参数', args),
      ];
      if (
        ['project_search', 'list_files', 'read_file', 'find_in_files', 'write_file', 'edit_file'].includes(tool.name)
      ) parts.push(field('来源项目', project));
      modal(tool.original, parts, async () => {
        let params;
        try {
          params = JSON.parse(args.value);
        } catch {
          throw new Error('请检查 JSON 格式。');
        }
        const result = await direct('toolPreview', { name: tool.name, project: project.value, args: params });
        _confirmTool(result.preview);
        return false;
      }, '预览调用');
    }, 'play');
    open.disabled = !ai.home.standalone;
    content.append(
      el(
        'div',
        'source-row',
        el('div', 'sect-head', node('strong', tool.original), node('small', tool.server)),
        note(tool.description),
        el('div', 'row', open),
      ),
    );
  }
}
async function aiUsage(content, v, days = 30) {
  const data = await direct('usage', { days });
  if (!aiCurrent(v)) return;
  const period = select([['7', '近 7 天'], ['30', '近 30 天'], ['90', '近 90 天']], String(days));
  period.setAttribute('aria-label', '统计时间');
  period.onchange = act(() => aiUsage(content, v, Number(period.value)));
  const s = data.summary;
  const info = el('div', 'stats');
  for (const [label, n] of [['请求', s.calls], ['有回报', s.measured], ['输入', s.input], ['输出', s.output]]) {
    info.append(el('div', null, node('strong', Number(n).toLocaleString()), node('small', label)));
  }
  content.replaceChildren(period, info, note('Token 合计只包含服务实际回报的用量，未报告的请求不作估算。'));
  if (data.models.length) {
    const csv = '模型,请求,输入,输出\n' +
      data.models.map((m) => [m.model, m.calls, m.input, m.output].join(',')).join('\n');
    content.append(_staticPreview(csv, 'csv'));
  }
  content.append(sectionHeading('对话动态'));
  for (const c of data.activity) {
    content.append(btn(c.title + ' · ' + aiDate(c.updated), () => _readChat(c.id), 'chat', 'activity-line'));
  }
}
async function _customize(kind = 'models') {
  ai.shelf = kind;
  const v = aiView('library');
  ai.project = null;
  title('自定义', '本机工作台');
  const box = el('div', 'directory'), head = el('div', 'directory-head', node('h1', aiKinds[kind]));
  const nav = el('nav', 'section-nav');
  nav.setAttribute('aria-label', '自定义类别');
  for (
    const k of [
      'models',
      'bot',
      'room',
      'memory',
      'skill',
      'tools',
      'template',
      'artifact',
      'snippet',
      'routine',
      'usage',
    ]
  ) {
    const b = btn(aiKinds[k], () => _customize(k), aiIcons[k]);
    b.setAttribute('aria-pressed', String(kind === k));
    nav.append(b);
  }
  const content = el('div', 'section-data', note('正在加载…'));
  box.append(head, el('div', 'custom-layout', nav, el('div', 'custom-main', note(aiHelp[kind]), content)));
  $('body').append(box);
  await Promise.all([aiHome(), aiRecents()]);
  if (!aiCurrent(v)) return;
  content.replaceChildren();
  if (kind === 'models') {
    if (ai.home.standalone) head.append(btn('添加服务', () => providerEditor(), 'plus', 'primary'));
    return providerList(content);
  }
  if (kind === 'tools') return toolList(content, v);
  if (kind === 'usage') return aiUsage(content, v);
  head.append(btn('新增' + aiKinds[kind], () => _resourceEditor(kind), 'plus', 'primary'));
  await aiRecords(kind, content, v);
}
