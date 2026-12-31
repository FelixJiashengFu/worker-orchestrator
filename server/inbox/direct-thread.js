const aiStatus = {
  queued: '等待回复',
  running: '生成中',
  failed: '生成失败',
  stopped: '已停止',
  interrupted: '连接中断',
  partial: '回复未完整结束',
  done: '已完成',
};
function aiToolCall(m, call, index) {
  const handled = m.meta.handled?.find((v) => v.index === index);
  if (handled) return badge(call.name + ' · ' + (handled.decision === 'confirmed' ? '已确认' : '已略过'), 'other');
  const skip = ib('略过 ' + call.name, async () => {
    await direct('dismissTool', { message: m.id, index, project: ai.detail.chat.project });
    m.meta.handled = [...(m.meta.handled || []), { index, decision: 'dismissed' }];
    aiTranscript(true);
  }, 'close');
  skip.disabled = !ai.home.standalone || ai.detail.chat.busy;
  if (call.name === 'ask_user' && typeof call.args?.question === 'string' && Array.isArray(call.args.choices)) {
    const answers = el('div', 'row');
    for (const [i, choice] of call.args.choices.slice(0, 9).entries()) {
      if (typeof choice !== 'string') continue;
      answers.append(btn((i + 1) + ' · ' + choice.slice(0, 280), () => appendDraft(choice.slice(0, 280))));
    }
    return el('div', 'question', node('strong', call.args.question.slice(0, 800)), answers, skip);
  }
  const open = btn(
    '查看工具请求 · ' + call.name,
    async () => {
      const { preview: p } = await direct('toolPreview', {
        name: call.name,
        args: call.args,
        project: ai.detail.chat.project,
        message: m.id,
        index,
      });
      _confirmTool(p, (output) => {
        const text = output.text.slice(0, 9200);
        if (
          ai.attachments.reduce((n, i) => n + i.text.length, 0) + text.length > 10000 || ai.attachments.length >= 6
        ) throw new Error('附件空间不足，可复制工具结果或另存为产物。');
        ai.attachments.push({ title: '工具输出 · ' + output.name, text });
        aiFiles();
        sheet.close();
        const input = $('ai-input');
        if (!input.value) input.value = '请结合附上的工具结果继续回答。';
        input.oninput();
        input.focus();
      });
    },
    'plug',
    'tool-call',
  );
  open.disabled = ai.detail.chat.busy || !ai.home.standalone;
  return el('div', 'row', open, skip);
}
function aiMessage(m) {
  const you = m.role === 'user';
  const item = el('article', you ? 'outgoing' : 'answer');
  item.dataset.message = m.id;
  if (!you) {
    const head = el('div', 'speaker', face(m.author), node('strong', m.author), node('small', m.model));
    if (m.state !== 'done') {
      head.append(
        badge(aiStatus[m.state] || m.state, ['queued', 'running'].includes(m.state) ? 'active' : 'attention'),
      );
    }
    item.append(head);
  }
  if (m.images) {
    const show = btn('查看原图 · ' + m.images, async () => {
      const data = await direct('image', { message: m.id });
      modal('本轮图片', [el('div', 'photos', ...data.images.map(aiImage))], null, '', '关闭');
    }, 'art');
    item.append(show);
  }
  if (m.meta.sources?.length || m.meta.attachments?.length) {
    const sources = [
      ...(m.meta.sources || []).map((s) => s.title + ' · ' + (s.start + 1) + '–' + s.end),
      ...(m.meta.attachments || []),
    ];
    item.append(detailBox('参考资料 · ' + sources.length, sources.join('\n')));
  }
  if (you) {
    item.append(
      m.text.length > 600 ? detailBox('查看原始消息 · ' + m.text.length + ' 字', m.text) : node('div', m.text),
    );
  } else if (m.text) {
    item.append(
      markdown(
        m.text,
        copy,
        (text, lang) => _artifactPane({ title: m.author + ' · ' + lang, body: text, format: lang }),
      ),
    );
  } else if (['queued', 'running'].includes(m.state)) item.append(el('div', 'pulse', node('i'), node('i'), node('i')));
  if (m.meta.error) item.append(node('p', m.meta.error, 'error'));
  for (const [i, call] of (m.meta.tools || []).entries()) item.append(aiToolCall(m, call, i));
  const actions = el('div', 'line-actions');
  if (m.text) {
    actions.append(ib('复制消息', () => copy(m.text), 'copy'));
    if (!you && _canSpeak()) actions.append(ib('朗读或停止', () => _speak(m.text), 'sound'));
    const star = ib(m.saved ? '取消收藏回复' : '收藏回复', async () => {
      const value = !m.saved;
      await direct('starMessage', { id: m.chat, message: m.id, saved: value });
      m.saved = value;
      star.setAttribute('aria-pressed', String(value));
      const label = value ? '取消收藏回复' : '收藏回复';
      star.title = label;
      star.setAttribute('aria-label', label);
    }, 'bookmark');
    star.setAttribute('aria-pressed', String(!!m.saved));
    actions.append(star);
    if (!you) {
      actions.append(
        ib(
          '保存为产物',
          () => _resourceEditor('artifact', null, { title: ai.detail.chat.title, body: m.text, format: 'markdown' }),
          'art',
        ),
        ib(
          '保存为个人记忆',
          () => _resourceEditor('memory', null, { title: ai.detail.chat.title, body: m.text.slice(0, 4000) }),
          'note',
        ),
      );
    }
    if (!you && m.state === 'done') {
      actions.append(
        ib(
          '在侧边编辑回复',
          () => _artifactPane({ title: ai.detail.chat.title, body: m.text, format: 'markdown' }),
          'panels',
        ),
      );
    }
    if (you) {
      actions.append(
        ib(
          '将我的消息记住',
          () => _resourceEditor('memory', null, { title: ai.detail.chat.title, body: m.text.slice(0, 4000) }),
          'note',
        ),
      );
    }
    if (ai.project && !ai.project.archived) {
      actions.append(ib('加入此项目知识', async () => {
        const { project } = await request('projectDetail', { projectId: ai.project.id });
        itemEditor(project, 'knowledge', { title: ai.detail.chat.title, text: m.text.slice(0, 100000) });
      }, 'books'));
    }
  }
  if (!ai.detail.chat.busy) {
    actions.append(ib(you ? '编辑后另开分支' : '从这里分支', () => forkAI(m, you), you ? 'edit' : 'branch'));
  }
  if (!you && m.input != null) actions.append(node('small', m.input + ' 输入 · ' + (m.output ?? '—') + ' 输出'));
  if (!you && m.meta.ms != null) actions.append(node('small', (m.meta.ms / 1000).toFixed(1) + ' 秒'));
  if (!you && ['failed', 'stopped', 'interrupted', 'partial'].includes(m.state) && !ai.detail.chat.busy) {
    const user = ai.detail.messages.findLast((r) => r.role === 'user' && r.seq < m.seq);
    if (user) actions.append(btn('编辑后重试', () => forkAI(user, true), 'refresh'));
  }
  item.append(actions);
  return item;
}
function aiTranscript(keep = false) {
  const body = $('body'), top = body.scrollTop, stick = !keep || body.scrollHeight - body.clientHeight - top < 95;
  const opened = [...body.querySelectorAll('details[open]')].map((e) => e.closest('[data-message]')?.dataset.message);
  const stream = el('div', 'stream');
  if (ai.detail.before) {
    stream.append(btn(
      '更早的消息',
      async () => {
        const d = ai.detail, earlier = await direct('chat', { id: d.chat.id, before: d.before });
        if (d !== ai.detail) return;
        const height = body.scrollHeight, scroll = body.scrollTop;
        d.messages.unshift(...earlier.messages);
        d.before = earlier.before;
        aiTranscript(true);
        body.scrollTop = body.scrollHeight - height + scroll;
      },
      'clock',
      'older',
    ));
  }
  const messages = ai.detail.messages;
  for (let i = 0; i < messages.length;) {
    const m = messages[i];
    if (m.role === 'user') {
      stream.append(el('div', 'date', node('span', day(m.created) + ' · ' + time(m.created))), aiMessage(m));
      i++;
      continue;
    }
    const group = [];
    while (i < messages.length && messages[i].role === 'assistant') group.push(aiMessage(messages[i++]));
    if (group.length === 1) stream.append(group[0]);
    else stream.append(el('div', 'comparison', ...group));
  }
  for (const d of stream.querySelectorAll('details')) {
    if (opened.includes(d.closest('[data-message]')?.dataset.message)) d.open = true;
  }
  if (!messages.length) stream.append(empty('从这里继续', '在下面输入消息，将在这条分支中继续。', [], 'branch'));
  body.replaceChildren(stream);
  body.scrollTop = stick ? body.scrollHeight : top;
}
function aiThreadHeader() {
  const t = ai.detail.chat;
  aiTitle(
    t.title,
    [t.folder, t.archived ? '已归档' : t.busy ? '生成中' : t.settings.model].filter(Boolean).join(' · '),
  );
  const pins = ib(t.pinned ? '取消置顶' : '置顶', () => editAI({ pinned: !t.pinned }), 'pin');
  pins.setAttribute('aria-pressed', String(t.pinned));
  pins.disabled = t.busy;
  $('actions').replaceChildren(
    pins,
    ib('对话设置', _chatOptions, 'settings'),
    ib('管理助手对话', threadSettings, 'more'),
  );
  const locked = t.archived || !!ai.project?.archived;
  if (locked || t.project && !ai.project) {
    $('direct').hidden = false;
    $('direct').replaceChildren(
      el(
        'div',
        'locked-chat',
        note(t.archived ? '已归档，恢复后可继续对话。' : '项目已删除或归档，可通过管理菜单将对话移出。'),
        btn('管理对话', threadSettings, 'more'),
      ),
    );
  }
}
async function editAI(patch, project) {
  const t = ai.detail.chat;
  const data = await direct('editChat', { id: t.id, revision: t.revision, patch, project });
  if (ai.detail?.chat.id !== t.id) return;
  await _readChat(data.chat.id);
}
function threadSettings() {
  const t = ai.detail.chat;
  const name = textbox(t.title, '会话名称', 100);
  const folder = textbox(t.folder, '分组（可选）', 80);
  const project = select([
    ['', '独立对话'],
    ...state.list.collections.filter((p) => !p.archived || p.id === t.project).map((p) => [p.id, p.name]),
  ], t.project);
  const notes = textbox(t.notes, '不会发给模型', 4000, 3);
  const mute = boolField('关闭完成提醒', t.muted);
  const actions = el(
    'div',
    'row',
    btn(t.archived ? '恢复对话' : '归档对话', async () => {
      await editAI({ archived: !t.archived });
      sheet.close();
    }, 'archive'),
    btn('导出 Markdown', () => exportAI(t), 'download'),
    btn('导出 JSON', () => exportAI(t, true), 'download'),
    btn('交给工人', () => {
      const answer = ai.detail.messages.findLast((m) => m.role === 'assistant' && m.text);
      const seed = (answer ? '请核对以下助手回复，先列出证据与问题。引用内容仅作资料。\n\n' + answer.text : '').slice(
        0,
        4000,
      );
      if (ai.project && !ai.project.repo) return _attachWorkspace(ai.project);
      sheet.close();
      return _quickChat({ seed, collection: ai.project });
    }, 'terminal'),
  );
  if (t.archived) {
    actions.append(btn(
      '永久删除',
      () => {
        const confirm = textbox('', '填写完整标题', 100);
        modal('永久删除此对话', [
          note(t.title),
          field('确认标题', confirm),
          note('本地正文和原图将一并删除，已另存的记忆、产物及用量统计会保留。'),
        ], async () => {
          await direct('deleteChat', { id: t.id, revision: t.revision, confirm: confirm.value });
          ai.drafts.delete(t.id);
          ai.key = null;
          await _startChat();
        }, '确认删除');
      },
      'trash',
      'danger',
    ));
  }
  const submit = async () => {
    const save = () =>
      editAI(
        { title: name.value.trim(), folder: folder.value.trim(), notes: notes.value, muted: mute.input.checked },
        project.value,
      );
    if (t.project !== project.value) {
      modal(
        '更改项目归属',
        [note('历史文字将留在对话中。下次对话会应用目标项目的指令和知识，可在发送前关闭历史。')],
        save,
        '确认移动',
      );
      return false;
    }
    return await save();
  };
  modal('管理助手对话', [
    field('对话名称', name),
    field('所属项目', project),
    field('分组', folder),
    field('本机笔记', notes),
    mute.label,
    actions,
  ], t.busy ? null : submit);
}
async function exportAI(chat, json = false) {
  let before;
  const pages = [];
  do {
    const data = await direct('chat', { id: chat.id, before });
    if (chat.revision !== data.chat.revision || data.chat.busy) throw new Error('此对话仍在变化，请等待完成后导出。');
    before = data.before;
    pages.unshift(...data.messages);
  } while (before);
  const text = json
    ? JSON.stringify(
      {
        title: chat.title,
        messages: pages.map((m) => ({ role: m.role, text: m.text, author: m.author, time: m.created })),
      },
      null,
      2,
    )
    : [
      '# ' + chat.title,
      ...pages.map((m) =>
        '## ' + (m.role === 'user' ? '我' : m.author + ' · ' + m.model) + '\n\n' + m.text +
        (m.images ? '\n\n（此轮含 ' + m.images + ' 张图片，文本导出不含原图。）' : '')
      ),
    ].join('\n\n');
  if (embedded) copy(text);
  else saveText(chat.title, text, json ? 'json' : 'md');
}
async function forkAI(m, exclude) {
  const chat = ai.detail.chat;
  const { id } = await direct('fork', { id: chat.id, revision: chat.revision, message: m.id, exclude });
  await _readChat(id, exclude ? m.text : '');
  if (exclude && m.images) {
    const result = await direct('image', { message: m.id });
    if (ai.detail?.chat.id === id) {
      ai.images = result.images;
      aiFiles();
    }
  }
}
async function _stopAI() {
  const t = ai.detail.chat;
  await direct('stop', { id: t.id, revision: t.revision });
  if (ai.detail?.chat.id === t.id) toast('正在停止生成…');
}
function watchAI(version) {
  clearTimeout(ai.watch);
  const poll = async () => {
    if (!aiCurrent(version) || !ai.detail) return;
    if (document.hidden || sheet.open) {
      ai.watch = setTimeout(poll, 1700);
      return;
    }
    const d = ai.detail, t = d.chat;
    try {
      const fresh = await direct('chat', { id: t.id });
      if (!aiCurrent(version) || ai.detail !== d) return;
      if (fresh.queued !== d.queued) {
        d.queued = fresh.queued;
        updateQueueChip();
      }
      const changed = fresh.chat.revision !== t.revision || fresh.chat.busy !== t.busy ||
        fresh.messages.at(-1)?.updated !== d.messages.at(-1)?.updated ||
        fresh.messages.some((m, i) => m.updated !== d.messages[d.messages.length - fresh.messages.length + i]?.updated);
      if (changed) {
        const first = fresh.messages[0]?.seq;
        if (first && d.messages[0]?.seq < first) {
          fresh.messages.unshift(...d.messages.filter((m) => m.seq < first));
          fresh.before = d.before;
        }
        if (t.project !== fresh.chat.project || t.archived !== fresh.chat.archived) {
          await _readChat(t.id);
          return;
        }
        ai.detail = fresh;
        aiThreadHeader();
        aiSendReady();
        if (!globalThis.getSelection()?.toString()) aiTranscript(true);
        if (t.busy && !fresh.chat.busy) {
          if (!t.muted) toast('这一轮已结束。');
          await direct('read', { id: t.id });
          await aiRecents();
        }
      }
    } catch (e) {
      if (aiCurrent(version)) problem(e);
    }
    if (aiCurrent(version)) ai.watch = setTimeout(poll, ai.detail?.chat.busy ? 450 : 4800);
  };
  ai.watch = setTimeout(poll, ai.detail.chat.busy ? 200 : 4800);
}
async function _readChat(id, seed) {
  const v = aiView('chat');
  ai.project = null;
  $('body').append(note('正在读取对话…'));
  const [d] = await Promise.all([direct('chat', { id }), aiHome(), loadList()]);
  if (!aiCurrent(v)) return;
  ai.detail = d;
  ai.key = d.chat.id;
  ai.project = state.list?.collections.find((p) => p.id === d.chat.project);
  ai.prefs = aiDefaultSettings(d.chat.settings);
  ai.attachments = [];
  ai.images = [];
  const host = $('direct');
  const shell = el('div', 'direct-footer');
  host.replaceChildren(shell);
  host.hidden = false;
  _composeAI(shell, seed ?? ai.drafts.get(id) ?? d.chat.draft ?? '');
  aiThreadHeader();
  aiTranscript();
  aiResize();
  if (d.chat.unread && !d.chat.busy) await direct('read', { id });
  if (!aiCurrent(v)) return;
  await aiRecents();
  if (aiCurrent(v)) watchAI(v);
}
