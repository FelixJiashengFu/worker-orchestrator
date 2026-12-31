// A direct model conversation never inherits a worker's Git or shell permissions.
const ai = {
  home: null,
  view: '',
  detail: null,
  prefs: null,
  drafts: new Map(),
  attachments: [],
  images: [],
  filter: 'all',
  folder: '',
  query: '',
  offset: 0,
  shelf: 'bot',
  selection: null,
  querySerial: 0,
  version: 0,
  watch: null,
  scroll: null,
  stopWatch: null,
  active: null,
  project: null,
  feed: null,
};
const direct = (action, params = {}) => post({ action, ...params }, '/api/assistant');
const aiVersion = () => ++ai.version;
function aiCurrent(v) {
  return v === ai.version && desk.open && (state.view === 'assistant' || state.view === 'project' && aiMode());
}
function blankAI() {
  return {
    provider: '',
    model: '',
    bot: '',
    room: '',
    system: '',
    skills: [],
    memories: [],
    tools: [],
    effort: 'auto',
    stream: ai.defaults?.stream ?? true,
    historyChars: ai.defaults?.historyChars ?? 24000,
    autoTools: !!ai.defaults?.autoTools,
    autoSkills: !!ai.defaults?.autoSkills,
    recall: !!ai.defaults?.recall,
    useKnowledge: true,
    useProjectMemory: true,
  };
}
function aiMode() {
  return desk.dataset.mode === 'assistant';
}
function _workbenchMode(mode) {
  const changed = desk.dataset.mode !== mode;
  desk.dataset.mode = mode;
  const direct = mode === 'assistant';
  $('assistant').setAttribute('aria-pressed', String(direct));
  $('workers-mode').setAttribute('aria-pressed', String(!direct));
  if (changed) {
    clearTimeout(queryTimer);
    $('search').value = direct ? ai.query : prefs.query;
    $('search').placeholder = direct ? '搜索对话和消息' : '搜索会话、工人或笔记';
  }
}
function rememberAiDraft() {
  const input = $('ai-input');
  if (input && ai.key) {
    if (input.value || ai.detail?.chat.draft) ai.drafts.set(ai.key, input.value);
    else ai.drafts.delete(ai.key);
  }
}
function clearAi() {
  clearTimeout(ai.watch);
  clearTimeout(ai.stopWatch);
  clearTimeout(ai.queryTimer);
  ai.querySerial++;
  aiVersion();
  ai.speech?.abort();
  ai.speech = null;
}
function _assistantView(kind) {
  rememberAiDraft();
  clearAi();
  desk.dataset.canvas = '';
  $('inspect').setAttribute('aria-label', '会话信息');
  $('direct').hidden = true;
  $('direct').replaceChildren();
  if (kind === 'assistant') _workbenchMode('assistant');
  else if (!['project', 'projects'].includes(kind)) _workbenchMode('worker');
}
function aiView(view) {
  stashDraft();
  ++state.version;
  state.detail =
    state.ref =
    state.collection =
    state.profile =
      null;
  visible('assistant');
  desk.dataset.direct = view;
  ai.view = view;
  ai.detail = null;
  ai.key = null;
  $('direct').hidden = true;
  const b = $('body');
  b.replaceChildren();
  b.scrollTop = 0;
  aiNav();
  return ai.version;
}
function aiNav() {
  const items = [
    ['today', '今日动态', 'today', () => _daily()],
    ['history', '所有对话', 'clock', () => aiDirectory()],
    ['artifact', '产物', 'art', () => _customize('artifact')],
    ['personal', '自定义', 'settings', () => _customize('bot')],
    ['browser', '浏览器', 'globe', () => _webView()],
  ];
  const tab = ai.view === 'library' ? (ai.shelf === 'artifact' ? 'artifact' : 'personal') : ai.view;
  $('ai-nav').replaceChildren(...items.map(([id, label, svg, fn]) => {
    const b = btn(label, fn, svg);
    if (id === 'today') {
      b.id = 'desk-today-link';
      b.setAttribute('aria-label', '今日动态');
    }
    b.setAttribute('aria-current', String(tab === id));
    return b;
  }));
  $('ai-foot').replaceChildren(
    btn('模型与连接', () => _customize('models'), 'plug'),
    ib('用量统计', () => _customize('usage'), 'today'),
    ib('连接其他设备', () => _devices(), 'device'),
    ib('通用设置', () => _general(), 'settings'),
  );
}
function _assistantSearch() {
  ai.query = $('search').value.trim();
  ai.offset = 0;
  ai.querySerial++;
  clearTimeout(ai.queryTimer);
  ai.queryTimer = setTimeout(() => aiRecents().catch(problem), 170);
}
function aiTitle(t, subtitle) {
  title(t, subtitle || '');
  if (ai.project) projectCrumb(ai.project);
}
function aiDate(ts) {
  return day(ts) === '今天' ? time(ts) : day(ts);
}
function aiLabel(id) {
  return state.list?.collections?.find((p) => p.id === id)?.name;
}
function aiChatRow(c, compact) {
  const b = btn('', () => _readChat(c.id), null, compact ? 'history-mini' : 'chat-line');
  b.setAttribute('aria-current', String(ai.detail?.chat.id === c.id));
  b.dataset.chat = c.id;
  const mark = c.busy ? 'clock' : c.pinned ? 'pin' : c.archived ? 'archive' : 'chat';
  if (!compact || mark !== 'chat') glyph(b, mark);
  const text = el('div', 'line-text', node('strong', c.title));
  b.title = c.title;
  if (!compact) {
    const hint = [aiLabel(c.project), c.folder, c.turns + ' 轮', c.preview].filter(Boolean).join(' · ');
    text.append(node('small', hint));
  }
  b.append(text);
  if (c.unread && !c.muted) b.append(node('span', null, 'unread'));
  if (!compact) b.append(node('time', aiDate(c.updated)));
  return b;
}
async function aiRecents() {
  const k = ++ai.querySerial;
  const data = await direct('chats', {
    query: ai.query,
    filter: ai.filter,
    folder: ai.folder,
    offset: ai.offset,
    limit: 28,
  });
  if (k !== ai.querySerial || !desk.open || !aiMode()) return;
  const list = $('ai-recent'), top = list.scrollTop;
  const more = ib('筛选助手对话', aiFilters, 'filter');
  more.setAttribute('aria-pressed', String(!!ai.folder || ai.filter !== 'all'));
  const label = ai.folder ||
    ({ all: '最近对话', archive: '已归档', busy: '进行中', saved: '已收藏回复', pinned: '已置顶', unread: '未读' })[
      ai.filter
    ];
  const children = [el('div', 'history-head', node('span', label), more)];
  ai.folders = data.folders;
  for (const c of data.items) children.push(aiChatRow(c, true));
  if (!data.items.length) children.push(node('div', ai.query ? '没有找到对话' : '此处还没有对话', 'empty-history'));
  const pagination = el('div', 'row');
  if (ai.offset) {
    pagination.append(btn('上一页', () => {
      ai.offset = Math.max(0, ai.offset - 28);
      return aiRecents();
    }, 'back'));
  }
  if (data.total > ai.offset + 28) {
    pagination.append(btn('更多对话', () => {
      ai.offset += 28;
      return aiRecents();
    }, 'down'));
  }
  children.push(pagination);
  const focused = list.contains(document.activeElement) ? document.activeElement.dataset.chat : null;
  list.replaceChildren(...children);
  list.scrollTop = top;
  if (focused) {
    Array.from(list.querySelectorAll('[data-chat]')).find((e) => e.dataset.chat === focused)?.focus({
      preventScroll: true,
    });
  }
}
function aiFilters() {
  const folder = select([['', '全部分组'], ...(ai.folders || []).map((f) => [f, f])], ai.folder);
  const mode = select([['all', '最近对话'], ['busy', '进行中'], ['unread', '未读'], ['pinned', '置顶'], [
    'saved',
    '含收藏消息',
  ], ['archive', '归档']], ai.filter);
  modal('筛选助手对话', [field('视图', mode), field('分组', folder)], async () => {
    ai.filter = mode.value;
    ai.folder = folder.value;
    ai.offset = 0;
    await aiRecents();
    if (ai.view === 'history') await aiDirectory();
  }, '应用');
}
async function aiDirectory(project = '') {
  const v = aiView('history');
  ai.project = null;
  aiTitle('对话记录', '助手');
  const box = el('div', 'directory');
  const header = el(
    'div',
    'directory-head',
    node('h1', '对话'),
    el(
      'div',
      'row',
      btn('导入记录', _importChat, 'upload'),
      !embedded ? ib('备份和恢复对话', _archiveDialog, 'download') : null,
      btn('新建对话', () => _startChat(), 'plus', 'primary'),
    ),
  );
  const search = textbox('', '搜索标题、消息、model: 或 before:', 150);
  search.type = 'search';
  search.setAttribute('aria-label', '查找助手消息');
  const picker = select([['', '全部项目'], ...(state.list?.collections || []).map((p) => [p.id, p.name])], project);
  picker.setAttribute('aria-label', '按项目筛选');
  const filter = btn('筛选', aiFilters, 'filter');
  const results = el('div', 'chat-results'), pager = el('div', 'row');
  const tools = el('div', 'directory-tools', el('div', 'directory-search', icon('search'), search), picker, filter);
  const tabs = el('div', 'mini-tabs');
  const draw = async (offset = 0) => {
    const key = ++state.contentSerial;
    const data = await direct('chats', {
      offset,
      query: search.value.trim(),
      project: picker.value,
      filter: ai.filter,
      folder: ai.folder,
      limit: 25,
    });
    if (!aiCurrent(v) || key !== state.contentSerial) return;
    for (const b of tabs.children) b.setAttribute('aria-pressed', String(b.dataset.mode === ai.filter));
    results.replaceChildren(...data.items.map((c) => aiChatRow(c, false)));
    if (!data.total) results.append(empty('没有匹配的对话', '可以新建对话，或调整项目与筛选条件。', [], 'chat'));
    pager.replaceChildren();
    if (offset) pager.append(btn('上一页', () => draw(offset - 25), 'back'));
    if (data.total > offset + 25) pager.append(btn('下一页', () => draw(offset + 25), 'next'));
  };
  for (
    const [key, name] of [['all', '全部'], ['pinned', '已置顶'], ['unread', '未读'], ['saved', '收藏'], [
      'archive',
      '已归档',
    ]]
  ) {
    const b = btn(name, async () => {
      ai.filter = key;
      ai.offset = 0;
      await Promise.all([aiRecents(), draw()]);
    });
    b.dataset.mode = key;
    tabs.append(b);
  }
  picker.onchange = act(() => draw());
  let delay;
  search.oninput = () => {
    clearTimeout(delay);
    delay = setTimeout(() => {
      if (aiCurrent(v)) draw().catch(problem);
    }, 170);
  };
  box.append(header, tools, tabs, results, pager);
  $('body').append(box);
  await Promise.all([draw(), aiRecents()]);
}
async function _linkedChats(p, content) {
  const head = el(
    'div',
    'row',
    !p.archived && !aiMode() ? btn('项目新对话', () => _startChat({ project: p }), 'plus', 'primary') : null,
    btn('全部对话', () => aiDirectory(p.id), 'clock'),
  );
  const rows = el('div', 'chat-results');
  content.append(head, rows);
  const data = await direct('chats', { project: p.id, limit: 20 });
  if (!content.isConnected || state.projectTab !== 'direct') return;
  for (const row of data.items) rows.append(aiChatRow(row, false));
  if (!data.items.length) rows.append(note('在这里提问可直接使用项目资料，无需派工或修改代码。'));
}
async function aiHome() {
  const info = await direct('home');
  ai.home = info;
  _applyDefaults(info.preferences);
  return info;
}
function aiDefaultSettings(previous) {
  const prefs = { ...blankAI(), ...previous };
  const list = ai.home.providers.filter((p) => p.enabled && p.models.length);
  if (!previous?.provider && list.some((p) => p.id === ai.defaults?.provider && p.models.includes(ai.defaults.model))) {
    prefs.provider = ai.defaults.provider;
    prefs.model = ai.defaults.model;
  }
  const provider = list.find((p) => p.id === prefs.provider);
  if (!provider && !previous?.provider && list.length) {
    prefs.provider = list[0].id;
    prefs.model = list[0].models[0];
  }
  return prefs;
}
function aiHeader() {
  const p = ai.project;
  if (p) projectCrumb(p);
  $('actions').replaceChildren(btn('偏好设置', _chatOptions, 'settings', 'workspace-button'));
}
async function _startChat({ project = null, seed, settings } = {}) {
  const v = aiView('home');
  ai.project = project;
  aiTitle('新建对话', '');
  $('body').append(note('正在读取本机模型…'));
  const [info] = await Promise.all([aiHome(), aiRecents()]);
  if (!aiCurrent(v)) return;
  ai.prefs = aiDefaultSettings(settings || ai.selection);
  ai.key = 'chat:' + (project?.id || 'general');
  ai.attachments = [];
  ai.images = [];
  aiHeader();
  const hero = el('div', 'ai-home');
  const hour = new Date().getHours();
  const greeting = hour < 6
    ? '夜深了，有什么想法？'
    : hour < 12
    ? '早上好，聊点什么？'
    : hour < 18
    ? '下午好，聊点什么？'
    : '晚上好，聊点什么？';
  const named = info.preferences.data.name ? greeting.split('，')[0] + '，' + info.preferences.data.name : greeting;
  const h = el('div', 'ai-hello', icon('weave'), node('h1', project ? project.name : named));
  if (project) hero.append(h, node('p', project.description || '此对话会使用项目指令。', 'ai-subtitle'));
  else hero.append(h);
  const shortcuts = el('div', 'ai-starters');
  const add = (name, svg, fn) => shortcuts.append(btn(name, fn, svg));
  add('分析文档', 'file', () => _attachAI());
  add('帮我写作', 'pen', () => _promptShelf());
  add('对比模型', 'split', () => _routeDialog('compare'));
  add('团队讨论', 'group', () => info.rooms.length ? _routeDialog('room') : _customize('room'));
  if (!info.providers.some((p) => p.enabled && p.models.length)) {
    shortcuts.replaceChildren(
      btn('连接第一个模型', () => _customize('models'), 'plug'),
      btn('打开项目', () => projectsPage(), 'folder'),
      btn('使用本机工人', () => _quickChat({ seed: $('ai-input').value }), 'terminal'),
    );
    if (info.local?.available) shortcuts.prepend(btn('使用内置模型', () => _customize('models'), 'play'));
  }
  $('body').replaceChildren(hero);
  _composeAI(hero, seed ?? ai.drafts.get(ai.key) ?? '');
  hero.append(shortcuts);
  if (!mobile.matches) $('ai-input').focus({ preventScroll: true });
}
function _assistantRefresh() {
  if (ai.view === 'today') return _daily();
  if (ai.view === 'chat') return _readChat(ai.detail.chat.id);
  if (ai.view === 'history') return aiDirectory();
  if (ai.view === 'library') return _customize(ai.shelf);
  if (ai.view === 'browser') return _webView();
  if (ai.view === 'devices') return _devices();
  return _startChat({ project: ai.project, settings: ai.prefs });
}
function _initAssistant() {
  desk.addEventListener('close', _stopPulse);
  desk.addEventListener('close', () => canvasDrafts.clear());
  addEventListener('pagehide', _disconnectAll);
  desk.addEventListener('close', _disconnectAll);
  $('devices').onclick = act(() => _devices());
  desk.addEventListener('close', () => {
    rememberAiDraft();
    clearAi();
    ai.detail = null;
    ai.key = null;
    ai.images = [];
    ai.attachments = [];
  });
  document.addEventListener('keydown', (e) => {
    if (e.isComposing || sheet.open || !desk.open || !e.metaKey && !e.ctrlKey) return;
    if (e.shiftKey && e.key.toLowerCase() === 'i') {
      e.preventDefault();
      _daily().catch(problem);
      return;
    }
    if (e.key === ',' && aiMode()) {
      e.preventDefault();
      _customize('models').catch(problem);
    }
  });
}
