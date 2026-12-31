function _renderPins(collections) {
  const pins = collections.filter((p) => p.pinned && !p.archived);
  const host = $('pins');
  host.hidden = !pins.length;
  host.replaceChildren(node('span', '置顶项目', 'section'));
  for (const p of pins) {
    const b = btn('', () => projectPage(p.id), 'folder');
    b.append(node('span', p.name));
    b.setAttribute(
      'aria-current',
      String(['project', 'thread', 'new'].includes(state.view) && state.collection?.id === p.id),
    );
    b.title = p.name;
    host.append(b);
  }
}
function _contextPreview(p) {
  const parts = [sectionHeading(p.name, '项目资料')];
  if (p.instructions) parts.push(detailBox('项目指令', p.instructions, true));
  if (p.memory) parts.push(detailBox('项目记忆', p.memory, true));
  if (!p.knowledge) parts.push(note('本轮不附项目知识。'));
  else if (p.partial) {
    parts.push(
      note(
        '已在 ' + p.available + ' 份文档中按关键词检索，以下是实际发送的 ' + p.excerpts.length +
          ' 个片段。位置按文档字符计。',
      ),
    );
  }
  for (const c of p.excerpts) {
    parts.push(
      detailBox(c.title + (p.partial ? ' · ' + (c.start + 1) + '–' + c.end : ''), c.text, p.excerpts.length <= 2),
    );
  }
  return parts;
}
function workspaceLabel(repo) {
  if (!repo) return '个人项目';
  return state.list?.projects.find((p) => p.path === repo)?.name || repo.split(/[\\/]/).pop();
}
function projectEditor(p = null, linkedRepo = '', moving = null) {
  const name = textbox(p?.name, '例如，光谱数据分析', 80);
  const description = textbox(p?.description, '这个项目要解决什么问题？', 1500, 3);
  const parts = [field('项目名称', name), field('描述（可选）', description, '名称和描述只用于整理项目。')];
  const mode = select([['personal', '仅在本机保存对话和资料'], ['fresh', '创建空白工作区'], [
    'git',
    '关联本机 Git 仓库',
  ]], aiMode() ? 'personal' : 'fresh');
  const picker = workspaceInput(linkedRepo || prefs.project || state.currentRepo || state.project);
  if (linkedRepo) mode.value = 'git';
  if (!p) {
    mode.onchange = () => {
      picker.wrapper.hidden = mode.value !== 'git';
    };
    mode.onchange();
    parts.push(field('默认工作区', mode, '个人项目不需要 Git。使用工人时可以再关联工作区。'), picker.wrapper);
  } else {
    parts.push(note(p.repo ? '默认工作区 · ' + p.repo : '个人项目 · 尚未关联工作区'));
  }
  modal(p ? '编辑项目' : '新建项目', parts, async () => {
    if (!name.value.trim()) throw new Error('请填写项目名称。');
    const data = { name: name.value.trim(), description: description.value.trim() };
    const result = p
      ? await request('projectEdit', { projectId: p.id, version: p.version, patch: data })
      : await request('projectCreate', {
        data,
        repo: mode.value === 'git' ? picker.path.value.trim() : mode.value === 'personal' ? null : undefined,
      });
    if (moving) {
      await loadList();
      return confirmMove(moving, result.project);
    }
    await projectPage(result.project.id);
    toast(p ? '已更新项目' : '已创建项目');
  }, p ? '保存' : '创建项目');
}
function _attachWorkspace(p) {
  const picker = workspaceInput(prefs.project || state.currentRepo || '');
  const target = boolField('使用已有的本机 Git 仓库', false);
  picker.wrapper.hidden = true;
  target.input.onchange = () => {
    picker.wrapper.hidden = !target.input.checked;
  };
  modal('为项目关联工作区', [
    note(
      '为「' + p.name +
        '」创建空白 Git 工作区，或关联已有仓库。此操作不会派工或写入已有仓库，关联后将一直作为本项目的默认工作区。',
    ),
    target.label,
    picker.wrapper,
  ], async () => {
    await request('projectWorkspace', {
      projectId: p.id,
      version: p.version,
      repo: target.input.checked ? picker.path.value.trim() : undefined,
    });
    await projectPage(p.id);
  }, '关联工作区');
}
async function patchProject(p, patch) {
  await request('projectEdit', { projectId: p.id, version: p.version, patch });
  await refreshProjects(p.id);
}
async function refreshProjects(id) {
  if (state.view === 'projects') return projectsPage(state.directoryOptions);
  if (state.view === 'thread') {
    await loadList();
    await refreshThread(true);
    return;
  }
  if (state.view === 'project' && state.collection.id === id) return projectPage(id, state.projectTab);
  await loadList();
}
function projectActions(p) {
  const actions = el('div', 'menu-list');
  if (!p.archived) {
    actions.append(
      btn('编辑名称和描述', () => projectEditor(p), 'edit'),
      btn('只读 MCP 连接', () => accessDialog(p), 'plug'),
      btn(p.pinned ? '取消置顶' : '置顶到侧栏', async () => {
        await patchProject(p, { pinned: !p.pinned });
        sheet.close();
      }, 'pin'),
      btn('归档项目', () =>
        modal(
          '归档项目',
          [note('归档「' + p.name + '」后可继续查看对话、知识和看板。恢复后可继续编辑和派工。')],
          async () => {
            await patchProject(p, { archived: true });
            toast('项目已归档');
          },
          '归档',
        ), 'archive'),
    );
  } else {
    actions.append(
      btn('恢复项目', async () => {
        await patchProject(p, { archived: false });
        sheet.close();
      }, 'archiveUp'),
      btn(
        '删除项目',
        () => {
          const confirm = textbox('', '输入完整项目名称', 80);
          modal('永久删除项目', [
            note(
              '「' + p.name + '」中的指令、记忆、知识、看板和提示词将被永久删除。保留原始会话、任务日志和 Git 工作区。',
            ),
            field('输入名称以确认', confirm),
          ], async () => {
            await request('projectDelete', { projectId: p.id, version: p.version, confirmName: confirm.value });
            drafts.delete('new:' + JSON.stringify([p.repo, p.id, null]));
            await projectsPage();
            toast('项目已删除，会话仍在收件箱中');
          }, '永久删除');
        },
        'trash',
        'danger',
      ),
    );
  }
  if (p.repo) actions.append(btn('复制工作区路径', () => copy(p.repo), 'copy'));
  else if (!p.archived) actions.append(btn('关联工作区', () => _attachWorkspace(p), 'terminal'));
  actions.append(btn('导出项目资料', () => exportProject(p), 'download'));
  modal(p.name, [actions], null, '', '关闭');
}
async function accessDialog(p, mode = 'read') {
  const result = await request('projectAccess', { projectId: p.id, version: p.version, mode });
  const current = { ...p, version: result.version };
  if (mode !== 'read') await refreshProjects(p.id);
  const parts = [
    note(
      '授权后，连接的客户端可以查到此项目所有已启用文档的标题和正文，包括日后新增的内容。不会提供项目指令、记忆、任务、聊天或 Git 文件。',
    ),
  ];
  if (!result.connection) {
    parts.push(note('仅在本机使用。客户端把检索结果发给模型时，对应的供应商可能收到这些资料。'));
    modal('开启只读 MCP 连接', parts, async () => {
      await accessDialog(current, 'enable');
      return false;
    }, '允许检索已启用的知识');
    return;
  }
  const { name, config } = result.connection;
  const text = JSON.stringify({ mcpServers: { [name]: config } }, null, 2);
  parts.push(
    note('在同一台电脑的 Claude Desktop 或其他兼容客户端中合并此配置。请勿公开配置，其中含本机路径和连接标识。'),
    detailBox('本机 MCP 配置', text),
    btn('复制配置', () => copy(text), 'copy'),
  );
  parts.push(btn(
    '撤销只读连接',
    () => {
      modal('撤销只读连接', [
        note('所有使用此配置的客户端将无法继续读取。已经交给客户端的文字无法收回，可在客户端中移除旧配置。'),
      ], async () => {
        await request('projectAccess', { projectId: p.id, version: current.version, mode: 'disable' });
        await refreshProjects(p.id);
        toast('已撤销连接');
      }, '确认撤销');
    },
    'close',
    'danger',
  ));
  modal('只读 MCP 连接已开启', parts, null, '', '关闭');
}
function exportProject(p) {
  const knowledge = node('input'), memory = node('input');
  knowledge.type = memory.type = 'checkbox';
  knowledge.checked = true;
  const format = select([['json', '项目副本 · 可在其他电脑导入'], ['md', 'Markdown · 可直接阅读']], 'json');
  modal('导出项目资料', [
    field('格式', format),
    note('包含项目指令、任务、决策和提示词。不会附带对话、运行记录、MCP 连接或仓库路径。请先检查敏感内容。'),
    el('label', 'inline', knowledge, '包含所有项目知识（含停用项）'),
    el('label', 'inline', memory, '包含项目记忆'),
  ], async () => {
    const { bundle } = await request('projectExport', {
      projectId: p.id,
      version: p.version,
      knowledge: knowledge.checked,
      memory: memory.checked,
    });
    const out = ['# ' + bundle.name, bundle.description, '## 项目指令', bundle.instructions];
    if (bundle.memory) out.push('## 项目记忆', bundle.memory);
    for (const item of bundle.items) {
      out.push(
        '## ' + itemLabels[item.kind] + ' · ' + item.title + (item.kind === 'task' ? ' · ' + lanes[item.lane] : ''),
        item.text,
      );
    }
    const text = format.value === 'md' ? out.join('\n\n') : JSON.stringify(bundle, null, 2);
    if (embedded) copy(text);
    else saveText(p.name, text, format.value === 'md' ? 'md' : 'wo-project.json');
  }, embedded ? '复制内容' : '导出文件');
}
function importProject() {
  const picker = node('input');
  picker.type = 'file';
  picker.accept = '.json';
  modal('导入项目副本', [
    field('选择 .wo-project.json 文件', picker),
    note('导入会创建独立的新项目。请只导入来源可信的文件。'),
  ], async () => {
    const file = picker.files[0];
    if (!file || file.size > 24 * 1024 * 1024) throw new Error('请选择 24 MiB 以内的项目副本。');
    let b;
    try {
      b = JSON.parse(await file.text());
    } catch {
      throw new Error('文件不是有效的 JSON。');
    }
    if (
      b?.format !== 'worker-orchestrator.project.v1' || !Array.isArray(b.items) || typeof b.name !== 'string' ||
      b.items.length > 400
    ) throw new Error('不支持此项目副本，请检查文件。');
    const name = textbox(b.name.slice(0, 75) + ' · 副本', '新项目名称', 80);
    const instructions = boolField('保留并使用这些指令', false);
    const knowledge = boolField('允许引用原来已启用的知识', false);
    const target = boolField('关联到已有的 Git 工作区', false);
    const work = workspaceInput(state.currentRepo || prefs.project);
    work.wrapper.hidden = true;
    target.input.onchange = () => {
      work.wrapper.hidden = !target.input.checked;
    };
    const parts = [field('项目名称', name), note(b.items.length + ' 条资料。项目记忆默认关闭，复制后可单独启用。')];
    if (b.instructions) parts.push(detailBox('原项目指令', String(b.instructions), true), instructions.label);
    parts.push(
      detailBox('条目清单', b.items.map((i) => String(i?.title || '').slice(0, 100)).join('\n')),
      knowledge.label,
      target.label,
      work.wrapper,
    );
    modal('核对项目副本', parts, async () => {
      const { project } = await post({
        action: 'projectImport',
        bundle: b,
        name: name.value,
        knowledge: knowledge.input.checked,
        instructions: instructions.input.checked,
        repo: target.input.checked ? work.path.value.trim() : aiMode() ? null : undefined,
      }, '/api/inbox/import');
      await projectPage(project.id);
      toast('项目副本已导入');
    }, '导入新项目');
    return false;
  }, '下一步');
}
function folderIcon() {
  return el('span', 'directory-icon', icon('folder'));
}
function projectTile(p) {
  const button = btn('', () => projectPage(p.id), null, 'tile-open');
  const when = Math.max(p.updatedAt, p.lastChat);
  button.append(
    folderIcon(),
    node('strong', p.name),
    node('p', p.description || workspaceLabel(p.repo)),
    el(
      'div',
      'tile-meta',
      node('span', p.chats + ' 个对话'),
      node('span', p.knowledge + ' 份知识'),
      node('time', day(when) + ' ' + time(when)),
    ),
  );
  const more = ib('管理项目 ' + p.name, () => projectActions(p), 'more');
  const pin = ib((p.pinned ? '取消置顶 ' : '置顶 ') + p.name, () => patchProject(p, { pinned: !p.pinned }), 'pin');
  pin.setAttribute('aria-pressed', String(p.pinned));
  return el('article', 'tile', button, el('div', 'tile-tools', !p.archived ? pin : null, more));
}
async function projectsPage(configInput = {}) {
  const v = ++state.version;
  await loadList();
  if (v !== state.version || !desk.open) return;
  stashDraft();
  state.detail =
    state.collection =
    state.projectPage =
    state.ref =
      null;
  visible('projects');
  title('项目', '');
  const all = state.list?.collections || [];
  const config = state.directoryOptions = {
    view: configInput.view || 'active',
    q: configInput.q || '',
    sort: configInput.sort || 'recent',
  };
  const header = el(
    'div',
    'directory-head',
    node('h1', '项目'),
    el('div', 'row', btn('导入', importProject, 'upload'), btn('新建项目', () => projectEditor(), 'plus', 'primary')),
  );
  const search = textbox(config.q, '搜索项目', 120);
  search.type = 'search';
  search.setAttribute('aria-label', '搜索项目');
  const sort = select([['recent', '最近活动'], ['created', '创建时间'], ['name', '按名称']], config.sort);
  sort.setAttribute('aria-label', '项目排序');
  const tools = el('div', 'directory-tools');
  const grid = el('div', 'tiles');
  const tabs = el('div', 'mini-tabs');
  const draw = () => {
    config.q = search.value;
    config.sort = sort.value;
    const rows = all.filter((p) =>
      (config.view === 'archive' ? p.archived : !p.archived && (config.view !== 'pinned' || p.pinned)) &&
      [p.name, p.description, workspaceLabel(p.repo)].join(' ').toLowerCase().includes(config.q.trim().toLowerCase())
    );
    rows.sort((a, b) =>
      config.sort === 'name'
        ? a.name.localeCompare(b.name, 'zh-CN')
        : config.sort === 'created'
        ? b.createdAt - a.createdAt
        : Number(b.pinned) - Number(a.pinned) || Math.max(b.updatedAt, b.lastChat) - Math.max(a.updatedAt, a.lastChat)
    );
    grid.replaceChildren(...rows.map(projectTile));
    if (!rows.length) {
      grid.append(empty(
        config.q
          ? '没有匹配的项目'
          : config.view === 'archive'
          ? '暂无归档项目'
          : config.view === 'pinned'
          ? '还没有置顶项目'
          : '把相关对话放在一起',
        config.q
          ? '换个名称或描述试试。'
          : config.view === 'active'
          ? '为一组对话设置共用指令、参考资料和记忆。'
          : config.view === 'archive'
          ? '归档后仍可查看资料，随时可以恢复。'
          : '点击项目上的图钉，就能从侧栏快速打开。',
        !config.q && config.view === 'active' ? [btn('创建第一个项目', () => projectEditor(), 'plus')] : [],
        'folder',
      ));
    }
    for (const b of tabs.children) b.setAttribute('aria-pressed', String(b.dataset.section === config.view));
  };
  for (const [view, text] of [['active', '我的项目'], ['pinned', '已置顶'], ['archive', '已归档']]) {
    const b = btn(text, () => {
      config.view = view;
      draw();
    });
    b.dataset.section = view;
    tabs.append(b);
  }
  search.oninput = sort.onchange = draw;
  draw();
  tools.append(tabs, el('div', 'directory-search', icon('search'), search), sort);
  $('body').append(el('div', 'directory', header, tools, grid));
  renderList(state.list);
  if (!mobile.matches) search.focus({ preventScroll: true });
}
function confirmMove(detail, p) {
  modal(
    p ? '移动到「' + p.name + '」' : '从项目移出',
    [
      note(
        '原会话、Git 仓库和工作树保持不变。' +
          (p ? '下次发送将应用目标项目的指令和资料。' : '后续回复不再附加项目指令和知识。'),
      ),
      note(detail.row.repo),
      p && p.repo !== detail.row.repo ? note('注意，目标项目的默认工作区与当前会话不同，请检查共享的资料。') : null,
    ].filter(Boolean),
    async () => {
      await request('projectMove', {
        ref: detail.row.selected,
        projectId: p?.id ?? null,
        assignmentVersion: detail.assignmentVersion,
      });
      await loadList();
      await choose(detail.row.selected, false);
      toast(p ? '会话已移动' : '已移出项目');
    },
    p ? '确认移动' : '确认移出',
  );
  return false;
}
async function _moveDialog(detail) {
  if (!detail || detail.row.open) throw new Error('请等工人完成本轮回复后再移动会话。');
  await loadList();
  if (detail !== state.detail) return;
  const all = state.list.collections.filter((p) => !p.archived && p.id !== detail.project?.id);
  const rows = el('div', 'entries');
  const search = textbox('', '按名称查找项目', 100);
  search.type = 'search';
  search.setAttribute('aria-label', '查找项目');
  const move = (p) => confirmMove(detail, p);
  search.oninput = () => {
    rows.replaceChildren();
    if (detail.project) rows.append(btn('移出当前项目', () => move(null), 'exit'));
    for (const p of all.filter((p) => p.name.toLowerCase().includes(search.value.trim().toLowerCase()))) {
      const b = btn('', () => move(p), 'folder');
      b.append(el('div', null, node('strong', p.name), node('small', p.repo)));
      rows.append(b);
    }
  };
  search.oninput();
  modal(
    '移动到项目',
    [search, rows, btn('新建项目', () => projectEditor(null, detail.row.repo, detail), 'plus')],
    null,
    '',
    '取消',
  );
}

const itemLabels = { knowledge: '知识', task: '任务', prompt: '提示词', decision: '决策' };
const lanes = { todo: '待办', doing: '进行中', review: '待复核', done: '已完成' };
function boolField(text, checked) {
  const input = node('input');
  input.type = 'checkbox';
  input.checked = !!checked;
  return { input, label: el('label', 'inline', input, text) };
}
function projectNote(p, kind) {
  const memory = kind === 'memory';
  const text = textbox(
    p[kind],
    memory ? '记录已经确认的偏好、术语或事实…' : '例如，使用中文回答，先列出证据，再说明假设和不确定性。',
    4000,
    9,
  );
  const toggle = boolField('新消息默认使用项目记忆', p.useMemory);
  const parts = [
    field(
      memory ? '项目记忆' : '项目指令',
      text,
      memory ? '可在每次发送前关闭。其他聊天的正文不会自动写入记忆。' : '发送给本项目中每一位工人。请勿放入密钥。',
    ),
  ];
  if (memory) parts.push(toggle.label);
  modal(
    memory ? '编辑项目记忆' : '设置项目指令',
    parts,
    () => patchProject(p, { [kind]: text.value, ...(memory ? { useMemory: toggle.input.checked } : {}) }),
  );
}
function itemValues(item) {
  const { title, text, kind, lane, pinned, enabled } = item;
  return { title, text, kind, lane, pinned, enabled };
}
function itemEditor(p, kind, initial = {}) {
  const label = itemLabels[kind], knowledge = kind === 'knowledge';
  const name = textbox(initial.title?.slice(0, 100), label + '标题', 100);
  const max = knowledge ? 100000 : 4000;
  const text = textbox(
    initial.text || '',
    kind === 'prompt' ? '用 {{主题}} 留出每次使用时再填写的部分。' : '输入' + label + '内容…',
    max,
    knowledge ? 10 : 6,
  );
  const enabled = boolField('允许在项目对话中引用', initial.enabled !== false);
  const pin = boolField(knowledge ? '置顶，检索时优先考虑' : '置顶', initial.pinned);
  const lane = select(Object.entries(lanes), initial.lane || 'todo');
  const parts = [
    field('标题', name),
    field(
      kind === 'task' ? '任务详情（可选）' : '正文',
      text,
      knowledge
        ? '最长 100000 字。发送前可预览这次引用的片段。'
        : kind === 'prompt'
        ? '使用双花括号设置填空，例如 {{主题}}。'
        : '最多 4000 字。',
    ),
  ];
  if (knowledge) parts.push(enabled.label);
  if (knowledge && p.connected) parts.push(note('此项目有只读 MCP 连接，启用的内容也会对已连接的客户端可见。'));
  if (kind === 'task') parts.push(field('看板列', lane, '移动卡片只改变进度标记，派工仍需预览和确认。'));
  parts.push(pin.label);
  if (initial.id) {
    parts.push(btn(
      '移除' + label,
      () => {
        modal(
          '移除' + label,
          [note('从「' + p.name + '」中移除「' + initial.title + '」？已有的会话和工人任务将保留。')],
          async () => {
            await request('projectRemove', { projectId: p.id, itemId: initial.id, version: p.version });
            await refreshProjects(p.id);
            toast('已移除' + label);
          },
          '确认移除',
        );
      },
      'trash',
      'danger',
    ));
  }
  modal((initial.id ? '编辑' : '添加') + label, parts, async () => {
    const item = {
      kind,
      title: name.value.trim(),
      text: text.value,
      enabled: enabled.input.checked,
      pinned: pin.input.checked,
      lane: lane.value,
    };
    await request('projectSave', { projectId: p.id, version: p.version, itemId: initial.id, items: [item] });
    await refreshProjects(p.id);
    toast('已保存到「' + p.name + '」');
  });
}
async function _captureKnowledge(title, text) {
  const id = state.collection.id;
  const { project } = await request('projectDetail', { projectId: id });
  if (state.collection?.id === id) itemEditor(project, 'knowledge', { title, text });
}
function projectUpload(p) {
  const { box, picker } = filesPicker();
  const active = boolField('上传后允许在项目中引用', true);
  const parts = [
    box,
    note(
      '一次最多 20 个文件，每份不超过 100000 字，合计不超过 480 KiB。文档和图片单份上限为 6 MiB。只保存提取的文字。',
    ),
    active.label,
    btn('直接粘贴文本', () => itemEditor(p, 'knowledge'), 'note'),
  ];
  if (p.connected) parts.push(note('只读 MCP 连接已开启，启用的内容对已连接的客户端可见。'));
  modal('添加项目知识', parts, async () => {
    const data = (await readUploads(picker.files)).map((f) => ({
      ...f,
      kind: 'knowledge',
      enabled: active.input.checked,
    }));
    return reviewUploads(data, async (items) => {
      if (new TextEncoder().encode(JSON.stringify(items)).length > 480 * 1024) {
        throw new Error('提取后的正文超过 480 KiB，请分批添加。');
      }
      await request('projectSave', { projectId: p.id, version: p.version, items });
      await refreshProjects(p.id);
      toast('已加入 ' + items.length + ' 份知识');
    }, active.input.checked ? '保存并启用引用' : '仅保存文字');
  }, '添加到项目');
}
async function fetchItem(p, meta) {
  return (await request('projectItem', { projectId: p.id, itemId: meta.id })).item;
}
async function itemView(p, meta) {
  const item = await fetchItem(p, meta);
  const controls = el('div', 'row', btn('复制正文', () => copy(item.text), 'copy'));
  if (!p.archived) {
    controls.append(btn('编辑', () => itemEditor(p, item.kind, item), 'edit'));
    if (item.kind === 'prompt') controls.append(btn('使用提示词', () => usePrompt(item), 'pen'));
    if (item.kind === 'task') {
      controls.append(btn(
        '用此任务发起对话',
        async () => {
          const seed = (item.title + '\n\n' + item.text).trim();
          if (seed.length > 4000) throw new Error('标题和任务详情合计超过 4000 字，请先精简。');
          sheet.close();
          if (aiMode() || !p.repo) return _startChat({ project: p, seed });
          await _quickChat({ collection: p, task: item, seed, label: item.title });
        },
        'chat',
        'primary',
      ));
    }
    if (item.kind === 'decision') {
      controls.append(
        btn('加入项目知识', () => itemEditor(p, 'knowledge', { title: item.title, text: item.text }), 'books'),
      );
    }
    if (item.kind === 'knowledge') {
      const toggle = btn(item.enabled ? '停用引用' : '启用引用', async () => {
        await request('projectSave', {
          projectId: p.id,
          version: p.version,
          itemId: item.id,
          items: [{ ...itemValues(item), enabled: !item.enabled }],
        });
        await refreshProjects(p.id);
        sheet.close();
      }, 'books');
      controls.append(toggle);
    }
  }
  if (!embedded) controls.append(btn('下载', () => saveText(item.title, item.text, 'txt'), 'download'));
  const format = item.title.split('.').pop().toLowerCase();
  const content = el('div', 'file-preview', _staticPreview(item.text, format) || viewContent(item.text, format));
  modal(
    item.title,
    [
      controls,
      note(
        itemLabels[item.kind] + ' · ' + item.text.length.toLocaleString() + ' 字 · ' + day(item.updatedAt) + ' ' +
          time(item.updatedAt),
      ),
      content,
    ],
    null,
    '',
    '关闭',
  );
}
function usePrompt(item) {
  const names = [...new Set(Array.from(item.text.matchAll(/\{\{([^{}\n]{1,60})\}\}/g), (m) => m[1]))];
  if (names.length > 16) throw new Error('提示词最多可包含 16 个不同的填空。');
  const controls = new Map(names.map((key) => [key, textbox('', key, 1000)]));
  modal(
    '使用「' + item.title + '」',
    [node('pre', item.text, 'proposal'), ...names.map((k) => field(k, controls.get(k)))],
    () => {
      const text = item.text.replace(/\{\{([^{}\n]{1,60})\}\}/g, (_, key) => {
        const value = controls.get(key).value.trim();
        if (!value) throw new Error('请填写「' + key + '」。');
        return value;
      });
      appendDraft(text);
      setTimeout(() => {
        const target = $('ai-input') || input;
        target.focus();
        target.scrollIntoView({ block: 'center' });
      }, 10);
    },
    '插入草稿',
  );
}
async function _promptPicker(id) {
  const data = await request('projectDetail', { projectId: id });
  const list = el('div', 'entries');
  for (const meta of data.items.filter((i) => i.kind === 'prompt')) {
    list.append(btn(meta.title, async () => usePrompt(await fetchItem(data.project, meta)), 'pen'));
  }
  modal(
    '项目提示词',
    [
      list.children.length ? list : note('还没有提示词。创建后可在其他对话中重复使用。'),
      btn('添加提示词', () => itemEditor(data.project, 'prompt'), 'plus'),
    ],
    null,
    '',
    '关闭',
  );
}
function knowledgePanel(p, items) {
  const box = el('aside', 'knowledge');
  box.setAttribute('aria-label', '项目上下文');
  for (const [key, title] of [['instructions', '项目指令'], ['memory', '项目记忆']]) {
    const head = sectionHeading(title);
    if (!p.archived) head.append(ib('编辑' + title, () => projectNote(p, key), p[key] ? 'edit' : 'plus'));
    const group = el('div', 'knowledge-section', head);
    if (p[key]) {
      const content = btn(
        '',
        () => modal(title, [node('pre', p[key], 'proposal')], null, '', '关闭'),
        null,
        'note-preview',
      );
      content.append(node('span', p[key]));
      group.append(content);
      if (key === 'memory' && !p.useMemory) group.append(note('已关闭默认引用'));
    } else {
      const label = key === 'instructions' ? '设置每次对话共用的指令' : '记录偏好、术语和确认过的结论';
      group.append(p.archived ? note('暂无内容') : btn(label, () => projectNote(p, key), null, 'empty-note'));
    }
    box.append(group);
  }
  const docs = items.filter((i) => i.kind === 'knowledge');
  const head = sectionHeading('项目知识', String(docs.length));
  if (!p.archived) head.append(ib('添加项目知识', () => projectUpload(p), 'plus'));
  const group = el('div', 'knowledge-section', head);
  const list = el('div', 'docs-list');
  const query = textbox('', '搜索文档和正文', 120);
  query.type = 'search';
  query.setAttribute('aria-label', '搜索项目知识');
  const draw = (matches) => {
    list.replaceChildren();
    for (const meta of docs.filter((i) => !matches || matches.has(i.id))) {
      const b = btn('', () => itemView(p, meta), meta.pinned ? 'pin' : 'file');
      b.title = meta.title;
      b.append(
        el(
          'div',
          null,
          node('strong', meta.title),
          node('small', (meta.enabled ? '' : '停用 · ') + meta.size.toLocaleString() + ' 字'),
          matches?.get(meta.id) ? node('small', matches.get(meta.id), 'excerpt') : null,
        ),
      );
      list.append(b);
    }
    if (!list.children.length && docs.length) list.append(note('未找到文档。'));
  };
  let timer, serial = 0;
  query.oninput = () => {
    const key = ++serial, q = query.value.trim();
    clearTimeout(timer);
    if (!q) {
      draw();
      return;
    }
    timer = setTimeout(() =>
      request('projectSearch', { projectId: p.id, query: q }).then((data) => {
        if (key === serial && query.isConnected) draw(new Map(data.matches.map((m) => [m.id, m.excerpt])));
      }).catch(problem), 180);
  };
  draw();
  if (p.connected) group.append(btn('只读 MCP 已开启', () => accessDialog(p), 'plug'));
  if (docs.length) group.append(query);
  if (docs.length) {
    const count = docs.filter((d) => d.enabled).length;
    group.append(
      note(
        '已启用 ' + count + ' 份 · ' +
          (docs.reduce((sum, d) => sum + (d.enabled ? d.size + d.title.length + 30 : 0), 0) > 10000
            ? '按问题检索'
            : '按全文引用'),
      ),
      list,
    );
  } else group.append(note('上传文档、代码或文本，让项目里的对话都能引用。'));
  if (!p.archived) {
    group.append(el(
      'div',
      'row',
      btn('上传文件', () => projectUpload(p), 'upload'),
      btn('粘贴文本', () => itemEditor(p, 'knowledge'), 'note'),
    ));
  }
  box.append(group);
  return box;
}

function chatRows(p, target) {
  const search = textbox('', '搜索此项目的对话', 120);
  search.type = 'search';
  search.setAttribute('aria-label', '搜索项目对话');
  const results = el('div', 'project-chats'), pager = el('div', 'row');
  let serial = 0;
  const show = async (offset = 0) => {
    const key = ++serial;
    const data = await request('list', {
      filter: 'all',
      projectId: p.id,
      limit: 16,
      query: search.value.trim(),
      offset,
    });
    if (key !== serial || !target.isConnected) return;
    results.replaceChildren();
    pager.replaceChildren();
    for (const r of data.items) {
      const b = btn('', () => choose(r.selected), 'chat');
      const status = r.asked ? '待答复' : statusNames[r.state] || r.state;
      b.append(
        el(
          'div',
          null,
          node('strong', r.title),
          node(
            'small',
            [r.agents.join('、'), r.turns + ' 轮', r.repo !== p.repo ? r.workspace : ''].filter(Boolean).join(' · '),
          ),
        ),
        badge(status, r.phase),
        node('time', day(r.updatedAt) + ' ' + time(r.updatedAt)),
      );
      results.append(b);
    }
    if (!data.total) {
      results.append(note(
        search.value
          ? '没有匹配的对话。'
          : p.archived
          ? '此项目中还没有对话。'
          : '发送上方的第一条消息，或从已有会话选择「移动到项目」。',
      ));
    }
    if (data.offset > 0) pager.append(btn('上一页', () => show(data.offset - 16), 'back'));
    if (data.offset + 16 < data.total) pager.append(btn('下一页', () => show(data.offset + 16), 'next'));
  };
  let delay;
  search.oninput = () => {
    clearTimeout(delay);
    serial++;
    delay = setTimeout(() => show().catch(problem), 200);
  };
  target.append(search, results, pager);
  show().catch(problem);
}
function projectBoard(p, items, target) {
  const board = el('div', 'kanban');
  const cards = items.filter((i) => i.kind === 'task');
  const links = el('div', 'board-links');
  for (const [key, label] of Object.entries(lanes)) {
    const lane = cards.filter((c) => c.lane === key);
    const head = sectionHeading(label, String(lane.length));
    if (!p.archived) head.append(ib('添加任务到' + label, () => itemEditor(p, 'task', { lane: key }), 'plus'));
    const column = el('section', 'lane', head);
    column.dataset.lane = key;
    for (const meta of lane) {
      const b = btn('', () => itemView(p, meta), null, 'kanban-card');
      b.append(node('strong', meta.title), node('small', meta.preview.slice(0, 100)));
      const box = el('div', 'task-card', b);
      if (!p.archived) {
        const selectLane = select(Object.entries(lanes), key);
        selectLane.setAttribute('aria-label', '移动任务 ' + meta.title);
        selectLane.onchange = act(async () => {
          selectLane.disabled = true;
          try {
            const item = await fetchItem(p, meta);
            await request('projectSave', {
              projectId: p.id,
              version: p.version,
              itemId: meta.id,
              items: [{ ...itemValues(item), lane: selectLane.value }],
            });
            await refreshProjects(p.id);
          } finally {
            selectLane.value = key;
            selectLane.disabled = false;
          }
        });
        box.append(selectLane);
      }
      column.append(box);
    }
    board.append(column);
  }
  target.append(board, links);
  if (!cards.length) {
    target.append(note('将工作拆成卡片。打开卡片可生成一条待确认的派工草稿。'));
    return;
  }
  request('list', { projectId: p.id, filter: 'all', limit: 100 }).then((data) => {
    if (!target.isConnected) return;
    for (const r of data.items) {
      for (const id of r.projectTasks || []) {
        const card = cards.find((c) => c.id === id);
        if (!card) continue;
        const b = btn(card.title + ' · ' + (statusNames[r.state] || r.state), () => choose(r.selected), 'chat');
        if (!links.children.length) links.append(sectionHeading('关联对话', '最近 100 条内'));
        links.append(b);
      }
    }
  }).catch(problem);
}
function projectSections(p, items, tab) {
  const tabs = el('div', 'mini-tabs');
  const content = el('div', 'section-content');
  const wrap = el('div', 'project-sections', tabs, content);
  const draw = (key) => {
    state.projectTab = key;
    content.replaceChildren();
    for (const b of tabs.children) b.setAttribute('aria-pressed', String(b.dataset.section === key));
    if (key === 'chats') return chatRows(p, content);
    if (key === 'task') return projectBoard(p, items, content);
    if (key === 'direct') return _linkedChats(p, content).catch(problem);
    if (!p.archived) content.append(btn('添加' + itemLabels[key], () => itemEditor(p, key), 'plus', 'add-item'));
    const list = el('div', 'entries');
    for (const i of items.filter((x) => x.kind === key)) {
      const b = btn('', () => itemView(p, i), i.pinned ? 'pin' : key === 'prompt' ? 'pen' : 'note');
      b.append(el('div', null, node('strong', i.title), node('small', i.preview.slice(0, 140))));
      list.append(b);
    }
    content.append(list);
    if (!list.children.length) {
      content.append(note(
        key === 'prompt'
          ? '把反复使用的提问保存成模板，填好变量即可插入草稿。'
          : '保存关键决定和理由。需要在对话中引用时，可将决策加入项目知识。',
      ));
    }
  };
  const pages = aiMode() ? [['direct', '对话'], ['chats', '工人']] : [['chats', '对话'], ['direct', '助手']];
  pages.push(['task', '看板'], ['prompt', '提示词'], ['decision', '决策']);
  for (const [key, label] of pages) {
    const b = btn(label, () => draw(key));
    b.dataset.section = key;
    tabs.append(b);
  }
  draw(tab || pages[0][0]);
  return wrap;
}
async function projectPage(id, tab) {
  const v = ++state.version;
  const [data] = await Promise.all([request('projectDetail', { projectId: id }), loadList()]);
  const p = data.project;
  if (v !== state.version || !desk.open) return;
  const useDirect = aiMode() || !p.repo;
  const [work] = await Promise.all([
    p.repo ? request('profile', { repo: p.repo }).catch(() => null) : null,
    useDirect ? aiHome() : null,
  ]);
  if (v !== state.version || !desk.open) return;
  const same = state.view === 'project' && state.collection?.id === id;
  const scroll = same ? $('body').scrollTop : 0;
  stashDraft();
  if (!same || state.project !== p.repo) setUpComposer({ repo: p.repo, profile: work?.profile || null, collection: p });
  else {
    state.collection = p;
    state.profile = work?.profile || null;
  }
  state.projectPage = data;
  state.projectDirect = useDirect;
  if (useDirect && !aiMode()) _workbenchMode('assistant');
  visible('project');
  if (useDirect) {
    aiNav();
    aiRecents().catch(problem);
  }
  title('', '');
  const back = $('parent');
  back.hidden = false;
  back.replaceChildren(icon('back'), node('span', '项目'));
  back.title = '所有项目';
  back.onclick = act(() => projectsPage(state.directoryOptions));
  const tools = $('actions');
  if (p.archived) tools.append(btn('恢复项目', () => patchProject(p, { archived: false }), 'archiveUp'));
  else {
    const pin = ib(p.pinned ? '取消置顶项目' : '置顶项目', () => patchProject(p, { pinned: !p.pinned }), 'pin');
    pin.setAttribute('aria-pressed', String(p.pinned));
    tools.append(pin, ib('编辑项目', () => projectEditor(p), 'edit'));
  }
  tools.append(ib('更多项目操作', () => projectActions(p), 'more'));
  const head = el(
    'div',
    'project-head',
    folderIcon(),
    node('h1', p.name),
    p.archived ? badge('已归档', 'archive') : null,
  );
  const main = el('div', 'project-main', head);
  if (p.description) main.append(node('p', p.description, 'project-blurb'));
  const details = el(
    'div',
    'project-meta',
    node('span', workspaceLabel(p.repo)),
    p.repo ? node('span', work ? '提交 ' + work.base.slice(0, 8) : '工作区离线') : null,
  );
  details.title = p.repo;
  if (!p.archived && useDirect) {
    details.append(btn('对话偏好', _chatOptions, 'settings'));
    if (!p.repo) details.append(btn('关联工作区', () => _attachWorkspace(p), 'terminal'));
    else if (work) {
      details.append(btn('交给工人', () => _quickChat({ collection: p, seed: $('ai-input').value }), 'terminal'));
    }
  }
  if (!p.archived && !useDirect) {
    details.append(btn('向助手提问', () => _startChat({ project: p, seed: input.value }), 'chat'));
  }
  if (work && !p.archived && !useDirect) details.append(btn('Bot 团队', () => openLibrary(p.repo), 'group'));
  main.append(details);
  if (!p.archived && useDirect) {
    const key = 'chat:' + id;
    if (ai.key !== key) {
      ai.prefs = aiDefaultSettings(ai.selection);
      ai.attachments = [];
      ai.images = [];
    }
    ai.key = key;
    ai.detail = null;
    ai.project = p;
    ai.view = 'project';
    const host = el('div', 'project-direct');
    main.append(host);
    _composeAI(host, ai.drafts.get(key) ?? '');
  } else if (!p.archived && work) main.append($('compose'));
  else {main.append(
      note(p.archived ? '项目已归档，恢复后可继续对话。' : '工作区暂时不可用，仍可查看对话、指令和知识。'),
    );}
  if (!same) state.knowledgeOpen = false;
  const docs = data.items.filter((i) => i.kind === 'knowledge').length;
  const toggle = btn(
    '',
    () => {
      state.knowledgeOpen = !state.knowledgeOpen;
      toggle.setAttribute('aria-expanded', String(state.knowledgeOpen));
    },
    'books',
    'context-toggle',
  );
  toggle.append(node('span', '指令、记忆和知识'), node('small', docs + ' 份文档'), icon('down'));
  toggle.setAttribute('aria-expanded', String(state.knowledgeOpen));
  toggle.setAttribute('aria-controls', 'desk-notebook');
  const notebook = knowledgePanel(p, data.items);
  notebook.id = 'desk-notebook';
  const layout = el('div', 'project-layout', main, toggle, notebook);
  $('body').append(layout);
  if (useDirect && !p.archived) {
    aiFiles();
    aiResize();
  }
  main.append(projectSections(p, data.items, tab));
  paintComposer();
  $('body').scrollTop = scroll;
  renderList(state.list);
}
