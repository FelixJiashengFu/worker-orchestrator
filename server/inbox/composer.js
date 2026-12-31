function setUpComposer(
  { repo, profile, collection = null, task = null, member, mode = 'ask', label = '', seed, retainCards = false },
) {
  if (!retainCards) memoryIds.clear();
  const draftKey = 'new:' + JSON.stringify([repo, collection?.id, task?.id]);
  Object.assign(state, {
    ref: null,
    detail: null,
    focus: null,
    tab: 'chat',
    anchorChanged: false,
    subject: label,
    project: repo || '',
    profile,
    scope: [],
    member: member || defaultMember(),
    mode,
    collection,
    projectTask: task,
    attachments: [],
    useKnowledge: true,
    useProjectMemory: true,
    draftKey,
    quote: null,
    queued: null,
  });
  input.value = seed ?? drafts.get(draftKey) ?? '';
  for (const id of ['checkpoint', 'context', 'memory']) $(id).querySelector('input').checked = false;
}
function composerSize() {
  if ($('compose').hidden) return;
  input.style.height = 'auto';
  input.style.height = Math.min(Math.max(50, input.scrollHeight + 1), 220) + 'px';
}
function projectCrumb(p) {
  const b = $('parent');
  b.hidden = !p;
  if (!p) return;
  b.replaceChildren(icon('folder'), node('span', p.name), icon('next'));
  b.title = '打开项目 · ' + p.name;
  b.onclick = act(() => projectPage(p.id));
}
function homeView(base) {
  visible('new');
  const repo = state.project;
  const workspace = state.profile?.name || repo.split(/[\\/]/).pop();
  const work = btn(workspace || '选择工作区', () => newThread({ repo, seed: input.value }), 'folder', 'workspace-button');
  work.title = repo ? repo + ' · ' + (base?.slice(0, 8) || '') : '选择本机工作区';
  work.append(icon('down'));
  if (state.collection) projectCrumb(state.collection);
  title(state.subject || '新建对话', '');
  $('actions').append(work);
  const hour = new Date().getHours();
  const greeting = hour < 6 || hour >= 18 ? '晚上好' : hour < 12 ? '上午好' : '下午好';
  const heading = el('div', 'welcome-title', icon('weave'), node('h1', greeting + '，今天想做什么？'));
  const home = el('div', 'home', heading, $('compose'));
  const actions = el('div', 'quick-actions');
  const offer = (text) => {
    if (!input.value.trim()) {
      input.value = text;
      input.oninput();
      input.focus();
      return;
    }
    modal(
      '插入提示词',
      [note('保留你已经写好的内容。'), node('pre', text, 'proposal')],
      () => appendDraft(text),
      '插入到草稿',
    );
  };
  actions.append(
    btn('梳理代码', () => offer('请先阅读这个项目，说明入口、主要模块和数据流，列出值得优先改进的三处。'), 'stack'),
    btn('审阅变更', () => offer('请审阅所选提交的变更，按影响排序，列出可复现的问题、文件位置和验证方法。'), 'check'),
    btn(
      '团队讨论',
      () => state.profile?.members.length ? selectTeam() : repo ? openLibrary(repo) : newThread({ seed: input.value }),
      'group',
    ),
    btn('打开项目', () => projectsPage(), 'folder'),
  );
  home.append(actions);
  if (!state.engines.length) home.append(note('未检测到可用的本机助手。可以先整理项目和资料，安装并登录助手后再发送。'));
  else if (!repo) home.append(note('可以先写下问题。发送前请选择 Git 工作区，或新建项目。'));
  $('body').append(home);
  paintComposer();
  if (!mobile.matches) input.focus({ preventScroll: true });
}
function selectTeam() {
  state.mode = 'room';
  state.scope = [];
  paintComposer();
  input.focus();
}
async function _quickChat({ repo, collection = null, seed, task = null, member, mode, label } = {}) {
  const v = ++state.version;
  const target = repo ?? collection?.repo ?? (prefs.project || state.currentRepo || state.list?.projects[0]?.path || '');
  const data = target ? await request('profile', { repo: target }).catch(() => null) : null;
  if (!desk.open || state.version !== v) return;
  if (collection && (!data || data.repo !== collection.repo || collection.archived)) {
    throw new Error('请恢复项目并确认默认 Git 工作区可用。');
  }
  stashDraft();
  setUpComposer({ repo: data?.repo || '', profile: data?.profile || null, collection, task, seed, member, mode, label });
  homeView(data?.base);
  if (state.list) renderList(state.list);
}
function appendDraft(text) {
  const target = $('ai-input') || input;
  const next = [target.value.trimEnd(), text].filter(Boolean).join('\n\n');
  if (next.length > target.maxLength) throw new Error('插入后会超过消息长度，请先精简草稿。');
  target.value = next;
  target.oninput();
  target.focus();
}
function projectOptions() {
  const p = state.collection;
  if (!p) return;
  const knowledge = node('input'), memory = node('input');
  knowledge.type = memory.type = 'checkbox';
  knowledge.checked = state.useKnowledge;
  memory.checked = state.useProjectMemory && p.useMemory;
  memory.disabled = !p.useMemory;
  modal('本轮项目资料', [
    sectionHeading(p.name),
    note('项目指令会应用到项目中的每次对话。最终发出的正文和资料可在预览里逐项检查。'),
    el('label', 'inline', knowledge, '引用已启用的项目知识'),
    el('label', 'inline', memory, p.useMemory ? '使用项目记忆' : '项目记忆已在项目设置中关闭'),
    btn('打开项目', () => {
      sheet.close();
      return projectPage(p.id);
    }, 'folder'),
  ], () => {
    state.useKnowledge = knowledge.checked;
    state.useProjectMemory = memory.checked;
    paintComposer();
  }, '应用');
}
function _composeExtras() {
  const p = state.collection;
  const b = $('project-context');
  b.hidden = !p;
  if (p) {
    b.replaceChildren(
      icon('books'),
      node('span', state.useKnowledge ? '项目资料' : '仅指令' + (p.useMemory && state.useProjectMemory ? '和记忆' : '')),
    );
    b.setAttribute('aria-pressed', String(state.useKnowledge));
    b.title = '本轮项目资料 · ' + p.name;
  }
  if (state.projectTask) {
    $('audience').append(btn('看板 · ' + state.projectTask.title, () => {
      state.projectTask = null;
      paintComposer();
    }, 'close'));
  }
  for (const entry of state.attachments) {
    $('audience').append(btn(entry.title, () => {
      state.attachments = state.attachments.filter((item) => item !== entry);
      paintComposer();
    }, 'close'));
  }
  composerSize();
}
const extractedFormat = /\.(pdf|docx|pptx|xlsx|png|jpe?g)$/i;
function filesPicker(multiple = true) {
  const picker = node('input');
  picker.type = 'file';
  picker.multiple = multiple;
  picker.setAttribute('aria-label', '选择文档');
  const box = el(
    'div',
    'drop-zone',
    icon('upload'),
    node('strong', '拖放文件到此处，或选择文件'),
    picker,
    note('支持 UTF-8 文本与代码。PDF、DOCX、PPTX、XLSX 和 PNG、JPEG 图片仅提取文字，数字和公式请核对。'),
  );
  for (const name of ['dragover', 'dragleave', 'drop']) {
    box.addEventListener(name, (e) => {
      e.preventDefault();
      box.dataset.drag = String(name === 'dragover');
      if (name === 'drop' && e.dataTransfer.files.length) {
        picker.files = e.dataTransfer.files;
        picker.dispatchEvent(new Event('change'));
      }
    });
  }
  return { box, picker };
}
async function documentText(file) {
  const binary = extractedFormat.test(file.name);
  if (!file.size || file.size > (binary ? 6 * 1024 * 1024 : 410000)) throw new Error(file.name + ' 为空或超过大小限制。');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (binary) {
    let raw = '';
    for (let i = 0; i < bytes.length; i += 32768) raw += String.fromCharCode(...bytes.subarray(i, i + 32768));
    const { text } = await post({
      action: 'documentText',
      format: file.name.split('.').pop().toLowerCase(),
      data: btoa(raw),
    }, '/api/inbox/document');
    return text;
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (text.includes('\0')) throw new Error();
    return text;
  } catch {
    throw new Error(file.name + ' 不是可读取的 UTF-8 文本。');
  }
}
async function readUploads(files, max = 20) {
  if (!files.length || files.length > max) throw new Error('请选择 1 至 ' + max + ' 个文件。');
  const result = [];
  for (const f of files) {
    const text = await documentText(f);
    if (!text.trim() || text.length > 100000) throw new Error(f.name + ' 的可读正文应为 1 至 100000 字。');
    result.push({ title: f.name, text });
  }
  return result;
}
function reviewUploads(items, accept, label) {
  if (!items.some((i) => extractedFormat.test(i.title))) return accept(items);
  const fields = items.map((i) => textbox(i.text, '核对正文', 100000, Math.min(10, Math.max(3, i.text.split('\n').length))));
  modal(
    '核对提取结果',
    [
      note(
        '只保存或共享下方文字，不会发出原件。请对照原件检查 OCR、分栏顺序、数字与公式。Excel 读取已保存的值，可能包含隐藏工作表。',
      ),
      ...items.map((i, index) => field(i.title, fields[index])),
    ],
    () => accept(items.map((item, index) => ({ ...item, text: fields[index].value }))),
    label,
  );
  return false;
}
function addAttachments(items) {
  if (items.some((i) => !i.text.trim())) throw new Error('附件正文不能为空。');
  const combined = [...state.attachments, ...items];
  if (combined.length > 6 || combined.reduce((sum, i) => sum + i.text.length, 0) > 10000) {
    throw new Error('附件合计最多 6 个、10000 字。较长的文档请放入项目知识库。');
  }
  state.attachments = combined;
  paintComposer();
}
function _attachDialog() {
  const { box, picker } = filesPicker();
  const buttons = el(
    'div',
    'row',
    btn('粘贴文本', () => {
      const name = textbox('摘录', '附件名称', 100);
      const text = textbox('', '仅附加到这条消息', 10000, 8);
      modal('粘贴文本', [field('附件名称', name), field('正文', text)], () => {
        if (!text.value.trim() || !name.value.trim()) throw new Error('附件标题和内容不能为空。');
        addAttachments([{ title: name.value, text: text.value }]);
      }, '附加');
    }, 'clip'),
  );
  if (state.collection) {
    buttons.append(
      btn('项目知识与记忆', projectOptions, 'books'),
      btn('使用项目提示词', () => _promptPicker(state.collection.id), 'pen'),
    );
  }
  if (state.project) buttons.append(btn('选择工作区资料', () => pickCards(state.project), 'star'));
  if (state.detail) {
    buttons.append(btn('待发列表', () => _outboxDialog(), 'clock'));
    if (input.value.trim()) buttons.append(btn('加入待发列表', () => _queueDraft(), 'plus'));
  }
  if (!state.detail) {
    buttons.append(btn('设置对话标题', () => {
      const titleInput = textbox(state.subject, '留空自动命名', 100);
      modal('设置对话标题', [field('标题', titleInput)], () => {
        state.subject = titleInput.value.trim();
        if (state.view === 'new') title(state.subject || '新建对话', '');
        toast(state.subject ? '已设置对话标题' : '将按第一条消息命名');
      });
    }, 'edit'));
  }
  modal('添加到本轮消息', [box, note('最多 6 个文件，共 10000 字。仅在确认派工后发送。'), buttons], async () => {
    return reviewUploads(await readUploads(picker.files, 6), addAttachments, '附加已核对的文字');
  }, '附加文件');
}
async function pickCards(repo, query = '', offset = 0) {
  const data = await request('cards', { repo, query, offset });
  const search = textbox(query, '标题、正文或标签', 120);
  const rows = el('div', 'entries');
  const selected = new Set(memoryIds);
  for (const c of data.items) {
    const b = btn('', () => {
      if (selected.has(c.id)) selected.delete(c.id);
      else if (selected.size < 6) selected.add(c.id);
      else throw new Error('最多选 6 项。');
      b.setAttribute('aria-pressed', String(selected.has(c.id)));
    }, c.kind === 'memory' ? 'note' : 'file');
    b.setAttribute('aria-pressed', String(selected.has(c.id)));
    b.append(el('div', null, node('strong', c.title), node('small', c.preview.slice(0, 100))));
    rows.append(b);
  }
  const find = el('div', 'find', search, btn('搜索', () => pickCards(repo, search.value.trim()), 'search'));
  const paging = el('div', 'row');
  if (offset) paging.append(btn('上一页', () => pickCards(repo, query, offset - 24)));
  if (offset + 24 < data.total) paging.append(btn('下一页', () => pickCards(repo, query, offset + 24)));
  modal('工作区资料', [
    find,
    note('手动选择至多 6 项，共 4000 字。'),
    data.total ? rows : note('没有匹配的记忆或收藏。'),
    paging,
  ], () => {
    memoryIds.clear();
    for (const id of selected) memoryIds.add(id);
    paintComposer();
  }, '应用');
}
function _canSpeak() {
  return !embedded && !!globalThis.speechSynthesis;
}
function _speak(text) {
  const speech = globalThis.speechSynthesis;
  if (speech.speaking) {
    speech.cancel();
    return;
  }
  const voice = speech.getVoices().find((v) =>
    v.localService && v.lang.startsWith(/[\u4e00-\u9fff]/.test(text) ? 'zh' : 'en')
  );
  if (!voice) throw new Error('没有找到对应语言的本机朗读语音。请在系统设置中添加。');
  const message = new SpeechSynthesisUtterance(text);
  message.voice = voice;
  message.lang = voice.lang;
  speech.speak(message);
  toast('正在朗读，再点一次停止');
}

async function _queueDraft() {
  const d = state.detail;
  if (!d || !input.value.trim()) return;
  const pending = d.prefs.outbox || [], text = input.value.trim();
  if (pending.length >= 8) throw new Error('待发列表已满，请先使用或移除一条。');
  if (pending.includes(text)) throw new Error('这条消息已在待发列表中。');
  if (state.attachments.length || state.quote || memoryIds.size || state.scope.length) {
    throw new Error('待发列表只保存正文。请先移除附件、引用和写入范围，发送前再选择。');
  }
  const original = input.value;
  await writePrefs({ outbox: [...pending, text], ...(original === d.prefs.draft ? { draft: '' } : {}) }, false);
  if (state.detail?.row.key !== d.row.key) return;
  if (input.value === original) {
    input.value = '';
    drafts.delete(d.row.key);
    state.queued = null;
  }
  if (sheet.open) sheet.close();
  paintComposer();
  toast('已在本机暂存，工人结束后可从待发列表选择。');
}
function _outboxDialog() {
  const d = state.detail, pending = d?.prefs.outbox || [];
  const parts = [note('最多暂存 8 条纯文本消息。选择后填入草稿，确认派工后才从列表移除。')];
  if (!pending.length) parts.push(note('目前没有待发消息。'));
  for (const [i, message] of pending.entries()) {
    const use = () => {
      if (d !== state.detail) return;
      state.queued = message;
      input.value = message;
      paintComposer();
      sheet.close();
      input.focus();
    };
    const fill = btn(message, () => {
      if (input.value.trim() && input.value !== message) {
        modal('替换当前草稿', [note('当前输入框中已有内容，确定用选中的待发消息替换？')], use, '替换');
      } else use();
    });
    const remove = ib(
      '移除第 ' + (i + 1) + ' 条待发消息',
      () =>
        modal('移除待发消息', [node('pre', message, 'proposal')], async () => {
          if (d !== state.detail) throw new Error('会话已变化，请重新选择。');
          await writePrefs({ outbox: pending.filter((m) => m !== message) }, false);
          if (state.queued === message) state.queued = null;
          paintComposer();
        }, '移除'),
      'trash',
    );
    parts.push(el('div', 'outbox-line', fill, remove));
  }
  modal('待发列表', parts, null, '', '关闭');
}
