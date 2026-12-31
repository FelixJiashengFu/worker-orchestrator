// The phone only exchanges structured messages with this page. It cannot call panel routes or see its key.
const paired = new Map();
function waitForIce(pc) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', changed);
      resolve();
    };
    const changed = () => {
      if (pc.iceGatheringState === 'complete') done();
    };
    const timer = setTimeout(done, 4500);
    pc.addEventListener('icegatheringstatechange', changed);
  });
}
function ship(d, payload) {
  if (d.closed || d.channel.readyState !== 'open') return;
  const raw = JSON.stringify(payload);
  if (raw.length > 260000 || d.channel.bufferedAmount > 1600000) {
    d.channel.send(JSON.stringify({ type: 'error', message: '内容太长，请在电脑上查看。' }));
    return;
  }
  for (let i = 0; i < raw.length; i += 12000) {
    d.channel.send(JSON.stringify({ type: 'part', more: i + 12000 < raw.length, body: raw.slice(i, i + 12000) }));
  }
}
function stopCasting(d) {
  if (!d.capture) return;
  for (const track of d.capture.getTracks()) track.stop();
  d.sender.replaceTrack(null).catch(() => {});
  d.capture = null;
  ship(d, { type: 'screen', show: false });
  paintDevices();
}
function closeDevice(d) {
  if (d.closed) return;
  d.closed = true;
  clearTimeout(d.until);
  clearTimeout(d.tick);
  clearInterval(d.feed);
  if (d.capture) stopCasting(d);
  if (d.invite) direct('device', { mode: 'cancel', id: d.invite.id }).catch(() => {});
  d.channel.close();
  d.pc.close();
  paired.delete(d.key);
  paintDevices();
}
async function screenShare(d) {
  if (d.capture) {
    stopCasting(d);
    return;
  }
  if (!navigator.mediaDevices?.getDisplayMedia) throw new Error('此浏览器不支持共享画面。');
  const media = await navigator.mediaDevices.getDisplayMedia({
    audio: false,
    video: { frameRate: { ideal: 6, max: 15 } },
  });
  try {
    if (d.closed || !d.accepted) throw new Error('设备已离线。');
    const track = media.getVideoTracks()[0];
    await d.sender.replaceTrack(track);
    d.capture = media;
    track.onended = () => stopCasting(d);
    ship(d, { type: 'screen', show: true });
    paintDevices();
  } catch (e) {
    for (const t of media.getTracks()) t.stop();
    throw e;
  }
}
function updateDeviceBadge() {
  const active = [...paired.values()].filter((d) => d.accepted && !d.closed);
  const bar = $('shared-footer');
  bar.replaceChildren();
  if (active.length) {
    const text = active.some((d) => d.capture)
      ? '正在共享画面'
      : active.some((d) => d.reader)
      ? '正在共享网页'
      : active.some((d) => d.terminal)
      ? '正在共享终端'
      : '已配对 ' + active.length + ' 台设备';
    bar.append(
      btn(text, () => _devices(), 'device'),
      ib('断开所有设备', () => {
        for (const d of paired.values()) closeDevice(d);
      }, 'close'),
    );
  }
}
function paintDevices() {
  updateDeviceBadge();
  if (state.view !== 'assistant' || ai.view !== 'devices') return;
  const host = $('peers');
  if (!host) return;
  host.replaceChildren();
  for (const d of paired.values()) {
    const head = sectionHeading(d.accepted ? d.name : '等待配对', d.accepted ? '已连接' : '确认后才会共享');
    const box = el('div', 'pair-card', head);
    if (d.accepted) {
      box.append(
        note(
          (d.reply ? '可查看对话，并在手机上核对后回复' : d.content ? '可查看对话正文' : '仅共享标题与状态') +
            (d.create ? ' · 可新建对话' + (d.startProject ? ' · ' + (aiLabel(d.startProject) || '项目') : '') : ''),
        ),
      );
      const row = el(
        'div',
        'row',
        btn('立即同步', () => syncDevice(d), 'refresh'),
        btn(d.capture ? '停止共享' : '共享画面', () => screenShare(d), 'panels'),
        btn('断开设备', () => closeDevice(d), 'close', 'danger'),
      );
      if (d.content && (d.reader || pageReader.page)) {
        row.append(btn(d.reader ? '停止共享网页' : '共享当前网页', () => shareReader(d), 'globe'));
      }
      if (d.content) row.append(btn(d.terminal ? '停止共享终端' : '共享指定终端', () => shareTerminal(d), 'terminal'));
      box.append(row);
    } else if (d.code) {
      box.append(
        note('请确认手机上显示的数字与下方完全一致。设备名由对方提供。'),
        node('strong', d.code, 'pair-code'),
        note(d.name),
      );
      const access = select([['status', '仅标题与进度'], ['content', '可查看最近对话与工人报告'], [
        'reply',
        '可查看并确认回复（可能计费）',
      ]], 'status');
      const create = boolField('同时允许使用已连接的模型发起新对话', false);
      const projects = select([
        ['', '独立对话'],
        ...(state.list?.collections || []).filter((p) => !p.archived).map((p) => [p.id, p.name]),
      ], '');
      const target = field('新对话所属项目', projects, '选定后，新消息预览会向手机显示该项目本轮使用的资料。');
      create.label.hidden = target.hidden = true;
      create.input.onchange = () => {
        target.hidden = access.value !== 'reply' || !create.input.checked;
      };
      access.onchange = () => {
        create.label.hidden = access.value !== 'reply';
        create.input.onchange();
      };
      const label = textbox('我的电脑', '给这台电脑取个名字', 40);
      box.append(
        field('允许该设备查看的内容', access, '覆盖当前面板最近 32 条助手对话和 48 条工人记录。请只授权自己的设备。'),
      );
      box.append(create.label, target, field('在手机上显示的电脑名称', label));
      box.append(el(
        'div',
        'row',
        btn('拒绝', () => closeDevice(d), 'close'),
        btn(
          '核对一致，允许连接',
          async () => {
            d.content = access.value !== 'status';
            d.reply = access.value === 'reply';
            d.accepted = true;
            d.create = d.reply && create.input.checked;
            d.startProject = d.create ? projects.value : '';
            clearTimeout(d.until);
            ship(d, {
              type: 'accepted',
              content: d.content,
              reply: d.reply,
              create: d.create,
              project: d.startProject ? projects.selectedOptions[0].text : '',
              label: label.value || '我的电脑',
            });
            d.feed = setInterval(() => syncDevice(d).catch(() => {}), 5000);
            paintDevices();
            await syncDevice(d);
          },
          'check',
          'primary',
        ),
      ));
    } else if (d.offer) {
      const display = textbox(d.offer, '', 110000, 2);
      display.readOnly = true;
      const response = textbox('', 'wo1.answer.…', 110000, 3);
      response.spellcheck = false;
      box.append(
        note('在随身工作台里粘贴邀请，再把手机生成的应答粘贴到这里。请通过可信渠道传递，邀请在 5 分钟后失效。'),
        field('电脑邀请', display),
        btn('复制电脑邀请', () => copy(d.offer), 'copy'),
        field('手机应答', response),
        el(
          'div',
          'row',
          btn(
            '核对连接',
            async () => {
              const sdp = await _rtc.unpack('answer', response.value);
              await d.pc.setRemoteDescription({ type: 'answer', sdp });
              d.offer = null;
              d.claimed = true;
              paintDevices();
            },
            'check',
            'primary',
          ),
          btn('取消邀请', () => closeDevice(d), 'close'),
        ),
      );
    } else if (d.invite) {
      if (d.invite.local) {
        const a = node('a', '在此电脑预览手机界面', 'external');
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.href = d.invite.url;
        box.append(note('当前仅本机演示。手机跨设备访问需要部署独立的 HTTPS 配对入口，见下方说明。'), a);
      } else {
        const qr = node('img');
        qr.alt = '一次性配对二维码';
        qr.src = d.invite.src;
        box.append(qr, btn('复制一次性邀请', () => copy(d.invite.url), 'copy'));
      }
      box.append(
        note('邀请将在 ' + time(d.invite.until) + ' 到期。请勿公开二维码或邀请地址。'),
        btn('取消邀请', () => closeDevice(d), 'close'),
      );
    } else {box.append(
        note(d.claimed ? '正在建立加密连接…' : '正在准备邀请…'),
        btn('取消邀请', () => closeDevice(d), 'close'),
      );}
    host.append(box);
  }
}
async function shareTerminal(d) {
  if (d.terminal) {
    d.terminal = null;
    ship(d, { type: 'terminal' });
    paintDevices();
    return;
  }
  const data = await request('terminals');
  if (!data.connected || !data.terminals.length) throw new Error('尚无可用的 herdr 终端。');
  const picker = select(data.terminals.map((t) => [t.id, t.name + ' · ' + t.id]), '');
  modal('共享指定终端', [
    field('只读终端', picker),
    note('手机会收到此终端的最新画面与最多 80 行历史。请确认内容可以共享，登录信息可能无法完全识别。'),
  ], async () => {
    if (d.closed || !d.content) return;
    d.terminal = picker.value;
    paintDevices();
    await syncDevice(d);
  }, '确认共享');
}
async function syncDevice(d) {
  if (!d.accepted || d.closed || d.syncing) return;
  d.syncing = true;
  try {
    const [chats, workers] = await Promise.all([
      direct('chats', { limit: 32 }),
      request('list', { filter: 'inbox', limit: 48 }),
    ]);
    if (d.closed) return;
    const feed = [
      ...chats.items.map((c) => ({
        id: c.id,
        kind: 'chat',
        title: c.title,
        at: c.updated,
        phase: c.busy ? 'active' : 'done',
        state: c.busy ? '生成中' : '已完成',
        unread: c.unread,
      })),
      ...workers.items.map((c) => ({
        id: c.selected,
        kind: 'worker',
        title: c.title,
        at: c.updatedAt,
        phase: c.phase,
        state: c.asked ? '等待回答' : statusNames[c.state] || c.state,
        unread: c.unread,
      })),
    ];
    d.visible = new Map(feed.map((r) => [r.id, r]));
    if (d.create) {
      const { providers } = await direct('providers');
      d.models = providers.filter((p) => p.enabled && !p.locked).flatMap((p) =>
        p.models.map((model) => ({ provider: p.id, model, label: p.name + ' · ' + model }))
      ).slice(0, 120);
    }
    ship(d, { type: 'feed', feed, models: d.models });
    if (d.reader) syncReader(d);
    if (d.content && d.terminal) {
      const id = d.terminal;
      const data = await request('screen', { terminal: id }).catch(() => null);
      if (id === d.terminal) {
        ship(d, { type: 'terminal', id, text: data?.text || '暂无画面', status: data?.status || '' });
      }
    }
    if (d.content && d.reading && d.visible.has(d.reading)) await deviceDetail(d, d.reading);
  } finally {
    d.syncing = false;
  }
}
async function deviceDetail(d, id) {
  const row = d.visible?.get(id);
  if (!d.content || !row) return;
  d.reading = id;
  if (row.kind === 'chat') {
    const data = await direct('chat', { id });
    if (d.closed || d.reading !== id || data.chat.archived) return;
    const messages = data.messages.slice(-20).map((m) => ({
      author: m.author || '我',
      role: m.role,
      text: m.text.slice(0, 4500),
      status: aiStatus[m.state],
    }));
    ship(d, {
      type: 'detail',
      id,
      title: row.title,
      messages,
      canReply: d.reply && !data.chat.busy,
      busy: data.chat.busy,
    });
  } else {
    const data = await request('thread', { ref: id });
    if (d.closed || d.reading !== id || data.row.selected !== id) return;
    const messages = [];
    for (const turn of data.turns.slice(-5)) {
      messages.push({ author: '我', role: 'user', text: turn.tasks[0].message.slice(0, 4500) });
      for (const t of turn.tasks) {
        messages.push({
          author: t.agent,
          role: 'assistant',
          text: t.lines.filter((l) => l.kind === 'answer').map((l) => l.text).join('\n').slice(0, 4200),
          status: statusNames[t.state],
        });
      }
    }
    const task = data.turns.at(-1)?.tasks.find((t) => t.ref === id);
    ship(d, {
      type: 'detail',
      id,
      title: row.title,
      messages,
      ask: task?.ask,
      canReply: d.reply && task?.canDiscuss,
      busy: data.row.open,
    });
  }
}
async function devicePreview(d, msg) {
  const row = msg.id === 'new' && d.create ? { kind: 'new', id: 'new' } : d.visible?.get(msg.id);
  if (!row || !d.reply || d.reading !== msg.id || typeof msg.text !== 'string' || msg.text.length > 4000) {
    throw new Error('请打开已授权的对话。');
  }
  const images = d.photo ? [d.photo] : [];
  let p;
  if (row.kind === 'new') {
    const route = d.models?.find((m) => m.model === msg.model && m.provider === msg.provider);
    if (!route) throw new Error('请选择可用的模型。');
    p = (await direct('preview', {
      data: { provider: route.provider, model: route.model, text: msg.text, project: d.startProject || '', images },
    }))
      .preview;
  } else if (row.kind === 'chat') {
    const data = await direct('chat', { id: row.id }), t = data.chat;
    if (t.busy || t.archived) throw new Error('对话已更改。');
    p = (await direct('preview', {
      data: {
        ...t.settings,
        id: t.id,
        revision: t.revision,
        text: msg.text,
        project: t.project,
        tools: [],
        autoTools: false,
        images,
      },
    })).preview;
  } else {
    const data = await request('thread', { ref: row.id });
    const t = data.turns.at(-1)?.tasks.find((t) => t.ref === row.id);
    if (!t?.canDiscuss || data.row.open || data.row.selected !== row.id) throw new Error('此任务暂时无法回复。');
    const member = {
      id: 'phone',
      name: '工人',
      engine: t.engine,
      model: t.configModel || t.model || '',
      effort: t.configEffort || t.effort || 'high',
      instructions: '',
    };
    p = (await request('preview', {
      mode: 'reply',
      ref: row.id,
      members: [member],
      text: msg.text,
      projectId: data.project?.id,
      assignmentVersion: data.assignmentVersion,
      shareContext: true,
    })).preview;
  }
  const serial = crypto.randomUUID();
  d.proposal = { serial, token: p.token, id: row.id, kind: row.kind };
  const target = p.members?.map((m) => m.author + ' · ' + m.route.model + ' · ' + m.route.base) ||
    p.recipients.map((m) => m.engine + ' · ' + m.resolved);
  const details = [
    p.text,
    p.base ? '工作区 ' + p.repo + '\n起点 ' + p.base : '',
    p.system,
    p.members?.map((m) => m.instruction).join('\n'),
    p.history?.map((h) => h.text).join('\n'),
    typeof p.context === 'string' ? p.context : '',
    p.project?.instructions,
    p.project?.memory,
    (p.project || p.context)?.excerpts?.map((c) => c.title + '\n' + c.text).join('\n'),
    p.context?.memory,
    p.memories?.map((m) => m.body).join('\n'),
  ].filter(Boolean).join('\n\n');
  ship(d, { type: 'preview', id: row.id, serial, target, details, photo: images.length > 0 });
}
async function handleDevice(d, msg) {
  if (d.closed || !msg || typeof msg !== 'object') return;
  if (msg.type === 'verify' && !d.code && !d.accepted) {
    d.code = await _rtc.code(d.pc);
    d.name = String(msg.name || '移动设备').replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 50);
    paintDevices();
    toast('请在设备页面核对配对码');
    return;
  }
  if (!d.accepted) return;
  if (msg.type === 'refresh') return syncDevice(d);
  if (msg.type === 'reader') return navigateSharedReader(d, msg);
  if (['open', 'back', 'new'].includes(msg.type)) {
    d.reading = null;
    d.proposal = null;
    d.photo = null;
    d.upload = null;
    if (msg.type === 'open') return deviceDetail(d, msg.id);
    if (msg.type === 'new' && d.create) d.reading = 'new';
    return;
  }
  if (
    msg.type === 'photo' && d.reply && d.reading === msg.id &&
    (d.reading === 'new' && d.create || d.visible?.get(msg.id)?.kind === 'chat')
  ) {
    if (msg.reset) {
      d.photo = null;
      d.upload = null;
      d.proposal = null;
      return;
    }
    if (typeof msg.part !== 'string' || msg.part.length > 16000) return;
    const data = (d.upload || '') + msg.part;
    if (data.length > 1400000) {
      d.upload = null;
      throw new Error('照片过大。');
    }
    if (msg.more) {
      d.upload = data;
      return;
    }
    d.photo = { title: '手机照片.jpg', mime: 'image/jpeg', data };
    d.upload = null;
    return;
  }
  if (msg.type === 'preview') return devicePreview(d, msg);
  if (
    msg.type === 'confirm' && d.reply && d.proposal && d.proposal.serial === msg.serial && d.proposal.id === d.reading
  ) {
    const plan = d.proposal;
    d.proposal = null;
    const result = plan.kind !== 'worker'
      ? await direct('send', { token: plan.token })
      : await request('send', { token: plan.token });
    d.photo = d.upload = null;
    d.reading = plan.kind === 'worker' ? result.ref : result.id;
    ship(d, { type: 'sent', id: d.reading });
    await syncDevice(d);
  }
}
async function invite(manual = false) {
  if (!globalThis.RTCPeerConnection) throw new Error('当前环境不支持 WebRTC。');
  if (paired.size >= 4) throw new Error('一次最多连接 4 台设备。');
  const config = _rtc.config($('ice').value, $('ice-user').value, $('ice-key').value);
  $('ice-key').value = '';
  const pc = new RTCPeerConnection(config), channel = pc.createDataChannel('orchestrator');
  const d = {
    key: crypto.randomUUID(),
    pc,
    channel,
    sender: pc.addTransceiver('video', { direction: 'sendonly' }).sender,
  };
  paired.set(d.key, d);
  paintDevices();
  d.until = setTimeout(() => {
    if (!d.accepted) closeDevice(d);
  }, manual ? 300000 : 120000);
  channel.onclose = () => closeDevice(d);
  channel.onmessage = (e) => {
    if (typeof e.data !== 'string' || e.data.length > 25000) return;
    let payload;
    try {
      payload = JSON.parse(e.data);
    } catch {
      return;
    }
    handleDevice(d, payload).catch((error) => ship(d, { type: 'error', message: error.message }));
  };
  pc.onconnectionstatechange = () => {
    if (['failed', 'closed'].includes(pc.connectionState)) closeDevice(d);
  };
  try {
    await pc.setLocalDescription(await pc.createOffer());
    await waitForIce(pc);
    if (d.closed) return;
    if (manual) {
      d.offer = await _rtc.pack('offer', pc.localDescription.sdp);
      paintDevices();
      return;
    }
    d.invite = await direct('device', { mode: 'offer', sdp: pc.localDescription.sdp });
    if (d.closed) {
      await direct('device', { mode: 'cancel', id: d.invite.id });
      return;
    }
    paintDevices();
    const poll = async () => {
      if (d.closed || !d.invite) return;
      try {
        const result = await direct('device', { mode: 'poll', id: d.invite.id });
        if (d.closed) return;
        if (result.ended) {
          closeDevice(d);
          return;
        }
        if (result.answer) {
          d.invite = null;
          d.claimed = true;
          paintDevices();
          await pc.setRemoteDescription({ type: 'answer', sdp: result.answer });
          return;
        }
        d.tick = setTimeout(poll, 1000);
      } catch {
        closeDevice(d);
        toast('未能完成配对，请重新邀请。');
      }
    };
    await poll();
  } catch (e) {
    closeDevice(d);
    throw e;
  }
}
function _devices() {
  aiView('devices');
  ai.project = null;
  title('设备', '由电脑确认每个连接');
  const box = el('div', 'directory'), list = el('div', 'peers');
  list.id = 'desk-peers';
  const add = btn('邀请设备', () => invite(false), 'plus', 'primary');
  add.disabled = embedded;
  const manual = btn('离线配对', () => invite(true), 'copy');
  manual.disabled = embedded;
  const advanced = el('details', 'ice-settings', node('summary', '跨网络连接（可选）'));
  const url = textbox('', 'turns:example.org:5349', 260),
    user = textbox('', '临时用户名', 180),
    pass = textbox('', '临时密码', 300);
  url.id = 'desk-ice';
  user.id = 'desk-ice-user';
  pass.id = 'desk-ice-key';
  pass.type = 'password';
  pass.autocomplete = 'new-password';
  advanced.append(
    note('同一网络通常可直连。跨网络时，可在两端填写自己的 STUN 或加密 TURN 服务。地址和临时凭据仅用于本次连接。'),
    field('ICE 服务器地址', url),
    el('div', 'pair', field('TURN 用户名', user), field('TURN 密码', pass)),
  );
  box.append(
    el('div', 'directory-head', node('h1', '连接设备'), el('div', 'row', manual, add)),
    note(
      embedded
        ? '请在独立窗口中发起配对。'
        : '两端保持页面打开。先核对六位数字，再决定是否允许查看正文和发送回复。关闭本窗口会断开连接。',
    ),
    list,
    note('无需部署服务器时，打开随身工作台，选择「离线配对」并交换邀请和应答。两端仍需网络互通。'),
    advanced,
    detailBox(
      '怎样用手机访问',
      '默认只在本机预览。跨设备使用时，请用 WO_MOBILE_PORT 指定独立配对端口，WO_MOBILE_ORIGIN 填写手机可访问的 HTTPS 源地址。可通过自己的 HTTPS 网关转发到此端口，或指定 WO_MOBILE_HOST、WO_MOBILE_TLS_CERT 和 WO_MOBILE_TLS_KEY。不要对外开放主面板端口。\\n\\n屏幕共享每次由电脑端主动选择窗口，不共享麦克风，不注入系统按键。设备需要能建立 WebRTC 直连。'
        .replaceAll('\\n', '\n'),
    ),
  );
  if (!embedded && (!navigator.mediaDevices?.getDisplayMedia || !globalThis.RTCPeerConnection)) {
    box.append(
      note('当前窗口可能不支持画面共享。可以在系统浏览器中打开同一工作台，然后从新窗口重新配对。'),
      btn('在系统浏览器打开助手', async () => {
        await post({ action: 'assistantBrowser' }, '/api/window');
        toast('请保持本机应用运行。');
      }, 'globe'),
    );
  }
  $('body').append(box);
  paintDevices();
  aiRecents().catch(problem);
}
function _disconnectAll() {
  for (const d of paired.values()) closeDevice(d);
}

function stopReader(d) {
  d.reader = null;
  ship(d, { type: 'reader' });
  paintDevices();
}
function shareReader(d) {
  if (d.reader) return stopReader(d);
  const page = pageReader.page;
  if (!page) throw new Error('请先在隔离浏览器中打开网页。');
  const control = boolField('允许在手机上翻页和打开同一来源的链接', false);
  modal('共享隔离浏览器', [
    note(page.url),
    note('将向此设备发送当前网页的画面与文字。同一网站内的后续页面也会共享。切换网站或关闭网页后自动停止。'),
    control.label,
  ], () => {
    if (!d.content || d.closed || page !== pageReader.page) throw new Error('页面或设备状态已变化。');
    d.reader = { id: page.id, origin: new URL(page.url).origin, control: control.input.checked, revision: 0 };
    paintDevices();
    syncReader(d);
  }, '确认共享网页');
}
function syncReader(d) {
  const p = pageReader.page, r = d.reader;
  if (!r || d.closed) return;
  if (!p || r.id !== p.id || new URL(p.url).origin !== r.origin) return stopReader(d);
  if (r.revision === p.revision) return;
  r.revision = p.revision;
  const links = r.control
    ? p.links.flatMap((l, index) =>
      new URL(l.url).origin === r.origin ? [{ index, title: l.title.slice(0, 120), url: l.url.slice(0, 320) }] : []
    ).slice(0, 30)
    : [];
  ship(d, {
    type: 'reader',
    title: p.title || r.origin,
    text: p.text.slice(0, 13000),
    image: p.image.length <= 190000 ? p.image : '',
    links,
    control: r.control,
    revision: r.revision,
  });
}
function _syncSharedReaders() {
  for (const d of paired.values()) if (d.reader) syncReader(d);
}
async function navigateSharedReader(d, msg) {
  const p = pageReader.page, r = d.reader;
  if (
    !d.content || !r?.control || d.closed || pageReader.pending || !p || p.id !== r.id || p.revision !== msg.revision ||
    msg.revision !== r.revision
  ) return;
  let params;
  if (msg.mode === 'scroll' && [-1, 1].includes(msg.delta)) params = { mode: 'scroll', delta: msg.delta * 630 };
  else if (
    msg.mode === 'link' && Number.isSafeInteger(msg.index) && p.links[msg.index] &&
    new URL(p.links[msg.index].url).origin === r.origin
  ) {
    params = { mode: 'link', index: msg.index };
  } else return;
  pageReader.pending = true;
  try {
    const next = await direct('browse', { id: p.id, revision: p.revision, ...params });
    if (p !== pageReader.page) return;
    pageReader.page = next;
    _syncSharedReaders();
    pageReader.paint?.(next);
  } catch (e) {
    if (d.reader) stopReader(d);
    throw e;
  } finally {
    pageReader.pending = false;
  }
}
