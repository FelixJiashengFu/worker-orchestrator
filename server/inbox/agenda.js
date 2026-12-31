let pulseTimer = 0, pulseRound = 0, pulseState, lastStyle = '';
function _applyDefaults(record) {
  if (!record) return;
  const d = ai.defaults = record.data;
  const signature = JSON.stringify([d.theme, d.face, d.fontSize]);
  if (lastStyle !== signature) {
    if (d.theme === 'auto') delete desk.dataset.theme;
    else desk.dataset.theme = d.theme;
    desk.dataset.face = d.face;
    desk.style.setProperty('--reading-size', d.fontSize + 'px');
    lastStyle = signature;
  }
  if (!pulseTimer && !embedded && desk.open) queuePulse();
}
async function _general() {
  const info = await aiHome(), d = info.preferences.data;
  const name = textbox(d.name, '可选', 32);
  const theme = select([['auto', '跟随面板'], ['light', '浅色'], ['dark', '深色']], d.theme);
  const face = select([['serif', '衬线字体'], ['system', '系统字体']], d.face);
  const font = textbox(d.fontSize, '17', 2);
  font.type = 'number';
  font.min = '14';
  font.max = '23';
  const enter = select([['desktop', '电脑 Enter，手机换行'], ['modifier', '⌘ / Ctrl + Enter'], [
    'always',
    '始终使用 Enter',
  ]], d.enter);
  const history = select([['0', '不附历史'], ['8000', '8,000 字'], ['24000', '24,000 字'], ['64000', '64,000 字'], [
    '128000',
    '128,000 字',
  ]], String(d.historyChars));
  const providers = aiTargets();
  const choice = select(
    [['', '使用首个可用模型'], ...providers.map((r, i) => [String(i), r.label])],
    String(providers.findIndex((r) => r.provider === d.provider && r.model === d.model)),
  );
  const stream = boolField('流式显示回复', d.stream);
  const memory = boolField('自动匹配个人记忆，发送前逐条列出', d.recall);
  const tools = boolField('按问题推荐只读工具，执行前逐项确认', d.autoTools);
  const skills = boolField('按 $技能名 或标签带入匹配的技能', d.autoSkills);
  const notify = boolField('有新回复、工人请求或例行任务到期时提醒我', d.notify);
  const extra = el('div', 'row');
  if (globalThis.Notification && !embedded) {
    extra.append(btn('允许系统通知', async () => {
      const granted = await Notification.requestPermission();
      if (granted !== 'granted') throw new Error('未获得系统通知权限。仍可查看应用内的提醒。');
      notify.input.checked = true;
      toast('系统通知已获授权，请保存设置。');
    }, 'alert'));
  }
  modal(
    '通用设置',
    [
      el('div', 'pair', field('称呼', name), field('外观', theme)),
      el('div', 'pair', field('回复字体', face), field('字号（14–23）', font)),
      field('预览消息的快捷键', enter, 'Shift + Enter 始终换行。'),
      notify.label,
      extra,
      note('仅在工作台运行时提醒。系统通知不包含消息正文。'),
      sectionHeading('新对话默认值'),
      field('首选模型', choice),
      field('历史上下文上限', history),
      stream.label,
      memory.label,
      skills.label,
      tools.label,
      detailBox(
        '键盘快捷键',
        '⌘ / Ctrl + K    搜索\n⌘ / Ctrl + Shift + O    新对话\n⌘ / Ctrl + Shift + P    项目\n⌘ / Ctrl + ,    模型与连接\n⌘ / Ctrl + Shift + I    今日动态\nEsc    关闭弹窗',
      ),
      !info.standalone ? note('请在独立窗口中修改通用设置。') : null,
    ].filter(Boolean),
    info.standalone
      ? async () => {
        if (!font.checkValidity() || !font.value) throw new Error('请输入 14 到 23 之间的整数字号。');
        const model = choice.value === '' ? null : providers[Number(choice.value)];
        const data = {
          name: name.value,
          enter: enter.value,
          theme: theme.value,
          face: face.value,
          fontSize: Number(font.value),
          provider: model?.provider || '',
          model: model?.model || '',
          notify: notify.input.checked,
          historyChars: Number(history.value),
          stream: stream.input.checked,
          recall: memory.input.checked,
          autoTools: tools.input.checked,
          autoSkills: skills.input.checked,
        };
        const stored = await direct('savePreferences', {
          id: info.preferences.id,
          revision: info.preferences.revision,
          data,
        });
        _applyDefaults(stored);
        ai.selection = null;
        if (ai.view === 'home' && state.view === 'assistant' && !ai.attachments.length && !ai.images.length) {
          await _startChat({ project: ai.project });
        }
        toast('已保存通用设置。当前对话保留原有配置。');
      }
      : null,
    '保存设置',
  );
}
function _stopPulse() {
  ++pulseRound;
  clearTimeout(pulseTimer);
  pulseTimer = 0;
  pulseState = null;
}
function queuePulse() {
  if (pulseTimer || !desk.open || embedded) return;
  const round = ++pulseRound;
  const tick = async () => {
    if (round !== pulseRound || !desk.open) return;
    try {
      const [data, rows] = await Promise.all([
        direct('pulse'),
        ai.defaults?.notify ? request('list', { filter: 'inbox', limit: 64 }) : null,
      ]);
      if (round !== pulseRound || !desk.open) return;
      const stamp = JSON.stringify(data.chats.map((c) => [c.id, c.busy, c.unread, c.pending, c.updated]));
      const items = [
        ...data.chats.filter((c) => !c.muted && !c.busy && (c.unread || c.pending)).map(
          (c) => [c.id, c.updated, c.pending ? '工具请求等待确认' : '有新的助手回复'],
        ),
        ...data.routines.filter((r) => r.due <= data.now).map((r) => [r.id, r.due, '例行任务已到期']),
        ...(rows?.items || []).filter((c) => !c.muted && !c.later && c.phase === 'attention').map(
          (c) => [c.key, c.revision, '工人正在等待处理'],
        ),
      ];
      const seen = new Map(items.map(([id, revision]) => [id, revision]));
      const b = $('today-link');
      if (b) {
        b.dataset.count = items.length ? String(items.length) : '';
        b.title = items.length + ' 条待处理动态';
      }
      if (pulseState && stamp !== pulseState.stamp && aiMode() && !$('ai-recent').contains(document.activeElement)) {
        await aiRecents();
      }
      if (round !== pulseRound || !desk.open) return;
      if (ai.defaults?.notify && pulseState) {
        const next = items.filter(([id, rev]) => pulseState.seen.get(id) !== rev && id !== ai.detail?.chat.id);
        if (next.length) {
          const text = next.length > 1 ? next.length + ' 条新动态' : next[0][2];
          if (!document.hidden) toast(text + ' · 查看今日动态');
          else if (globalThis.Notification?.permission === 'granted') {
            try {
              const n = new Notification('Orchestrator', { body: text, tag: 'orchestrator' });
              n.onclick = () => {
                globalThis.focus();
                if (desk.open && !sheet.open) _daily().catch(problem);
              };
            } catch { /* Reminders also remain in the feed. */ }
          }
        }
      }
      pulseState = { seen, stamp };
    } catch {
      /* Keep an unavailable panel from interrupting an active draft. */
    } finally {
      if (round === pulseRound && desk.open) pulseTimer = setTimeout(tick, document.hidden ? 16000 : 7500);
    }
  };
  pulseTimer = setTimeout(tick, 300);
}
async function _daily() {
  const v = aiView('today');
  ai.project = null;
  title('今日动态', '最近七天');
  const box = el('div', 'directory');
  const now = new Date();
  box.append(
    el(
      'div',
      'directory-head',
      node('h1', now.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })),
      el(
        'div',
        'row',
        btn('例行任务', () => _customize('routine'), 'clock'),
        btn('用量统计', () => _customize('usage'), 'today'),
      ),
    ),
  );
  const tabs = el('div', 'mini-tabs'), content = el('div', 'day-feed');
  box.append(tabs, content);
  $('body').append(box);
  let scope = 'all', entries = [];
  function draw() {
    content.replaceChildren();
    for (const b of tabs.children) b.setAttribute('aria-pressed', String(b.dataset.tab === scope));
    for (
      const [phase, title] of [['attention', '等你处理'], ['active', '进行中'], ['unread', '未读回复'], [
        'later',
        '接下来',
      ], ['done', '最近完成']]
    ) {
      const matches = entries.filter((e) => e.phase === phase && (scope === 'all' || scope === e.kind));
      if (!matches.length) continue;
      content.append(sectionHeading(title, String(matches.length)));
      for (const entry of matches) {
        const button = btn('', entry.open, null, 'chat-line');
        button.append(
          icon(entry.icon),
          el('div', 'line-text', node('strong', entry.title), node('small', entry.hint)),
          node('time', day(entry.at) + ' ' + time(entry.at)),
          icon('next'),
        );
        content.append(button);
      }
    }
    if (!content.children.length) {
      content.append(
        empty(
          '还没有动态',
          '这里会汇集工人请求、助手对话和到期事项。',
          [btn('新建对话', () => _startChat(), 'plus')],
          'today',
        ),
      );
    }
  }
  for (
    const [key, label] of [['all', '全部'], ['chat', '助手'], ['worker', '工人'], ['routine', '例行任务'], [
      'terminal',
      '终端',
    ]]
  ) {
    const b = btn(label, () => {
      scope = key;
      draw();
    });
    b.dataset.tab = key;
    tabs.append(b);
  }
  const update = async () => {
    const [data, workers, hc] = await Promise.all([
      direct('pulse'),
      request('list', { filter: 'inbox', limit: 100 }),
      request('terminals').catch(() => null),
    ]);
    if (!aiCurrent(v)) return;
    entries = [];
    for (const c of data.chats) {
      const phase = c.busy
        ? 'active'
        : c.pending || ['failed', 'interrupted', 'partial'].includes(c.state)
        ? 'attention'
        : c.unread
        ? 'unread'
        : 'done';
      entries.push({
        kind: 'chat',
        phase,
        icon: 'chat',
        title: c.title,
        hint: [aiLabel(c.project) || '助手', c.pending ? '有待确认的工具' : aiStatus[c.state]].filter(Boolean).join(
          ' · ',
        ),
        at: c.updated,
        open: () => _readChat(c.id),
      });
    }
    for (
      const c of workers.items.filter((c) =>
        c.phase === 'attention' || c.open || c.unread || data.now - c.updatedAt < 604800000
      )
    ) {
      entries.push({
        kind: 'worker',
        phase: c.later ? 'later' : c.phase === 'done' && c.unread ? 'unread' : c.phase,
        icon: 'group',
        title: c.title,
        hint: [c.workspace, c.asked ? '需要你的回答' : statusNames[c.state]].filter(Boolean).join(' · '),
        at: c.laterUntil || c.updatedAt,
        open: () => choose(c.selected),
      });
    }
    for (const r of data.routines) {
      entries.push({
        kind: 'routine',
        phase: r.due <= data.now ? 'attention' : 'later',
        icon: 'clock',
        title: r.title,
        hint: '例行任务 · ' + (r.interval ? '重复' : '单次'),
        at: r.due,
        open: async () => {
          const { item } = await direct('libraryGet', { kind: 'routine', id: r.id });
          const project = state.list?.collections?.find((p) => p.id === r.project);
          const parts = [
            note('预览草稿后仍需确认发送。'),
            node('pre', item.data.body, 'proposal'),
            btn('准备草稿', () => {
              if (r.project && (!project || project.archived)) throw new Error('请先恢复项目或调整例行任务。');
              sheet.close();
              return _fillPrompt(item.data, (seed) => _startChat({ seed, project }));
            }, 'pen'),
          ];
          modal(r.title, parts, async () => {
            await direct('routineNext', { kind: 'routine', id: r.id, revision: item.revision });
            await update();
          }, r.interval ? '推进到下一次' : '标记完成');
        },
      });
    }
    for (const t of hc?.terminals || []) {
      if (!t.attention && t.state === 'finished' && data.now - t.at > 604800000) continue;
      entries.push({
        kind: 'terminal',
        phase: t.attention ? 'attention' : t.state === 'finished' ? 'done' : 'active',
        icon: 'terminal',
        title: t.name,
        hint: 'herdr · ' + t.state,
        at: t.at,
        open: () => screen(t),
      });
    }
    entries.sort((a, b) => a.phase === 'later' && b.phase === 'later' ? a.at - b.at : b.at - a.at);
    draw();
  };
  await update();
  const refresh = async () => {
    if (!aiCurrent(v)) return;
    try {
      if (!sheet.open && !document.hidden && !content.contains(document.activeElement)) await update();
    } catch (e) {
      problem(e);
    }
    if (aiCurrent(v)) ai.watch = setTimeout(refresh, 15000);
  };
  if (aiCurrent(v)) ai.watch = setTimeout(refresh, 15000);
}
