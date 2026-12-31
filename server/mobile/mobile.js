'use strict';
const $ = (id) => document.getElementById(id);
const node = (tag, text) => {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = text;
  return n;
};
const note = (text) => $('status').textContent = text;
const initial = location.hash.slice(1);
if (initial) history.replaceState(null, '', location.pathname);
$('manual').hidden = !!initial;
const computers = new Map();
let selected = null,
  joining = null,
  adding = false,
  view = 'all',
  current = null,
  proposal = null,
  photo = '',
  serial = 0;
const show = (id, value) => {
  $(id).hidden = !value;
};
function send(d, data) {
  if (d?.channel?.readyState === 'open') {
    d.channel.send(JSON.stringify(data));
    return;
  }
  throw new Error('连接已断开，请重新配对。');
}
async function signal(data) {
  const response = await fetch('/pair', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    redirect: 'error',
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || '配对失败');
  return payload;
}
function clearPhoto() {
  ++serial;
  photo = '';
  $('photo').value = '';
  for (const id of ['thumbnail', 'check-photo']) {
    $(id).removeAttribute('src');
    show(id, false);
  }
  show('remove', false);
}
function clearDetails() {
  current = proposal = null;
  clearPhoto();
  $('messages').replaceChildren();
  $('options').replaceChildren();
  $('models').replaceChildren();
  for (const id of ['title', 'target', 'body']) $(id).textContent = '';
  $('text').value = '';
  $('confirm').close();
  $('copy-fallback').close();
  $('copy-text').value = '';
  show('detail', false);
  show('compose', false);
  show('route', false);
}
function resetPair() {
  joining = null;
  adding = false;
  $('digits').textContent = '';
  $('answer').value = $('invite').value = $('ice-key').value = '';
  for (const id of ['response', 'code', 'cancel-join']) show(id, false);
  show('manual', true);
  show('join', true);
  $('join').disabled = false;
  show('advanced', true);
  $('advanced').open = false;
}
function finish(d) {
  if (!d || d.closed) return;
  d.closed = true;
  clearTimeout(d.timer);
  computers.delete(d.key);
  d.channel?.close();
  d.pc.close();
  if (joining === d) resetPair();
  if (selected === d) {
    clearDetails();
    selected = computers.values().next().value || null;
  }
  d.stream = null;
  d.feed = [];
  d.terminal = null;
  d.reader = null;
  d.buffer = '';
  $('search').value = '';
  render();
  note('设备已断开。');
}
function select(d) {
  if (current && selected && !selected.closed) send(selected, { type: 'back' });
  selected = d;
  clearDetails();
  render();
}
function render() {
  const all = [...computers.values()];
  show('pair', adding || !!joining || !all.length);
  show('feed', !!selected && !current && !adding && !joining);
  show('computers', all.length > 1 && !current && !adding && !joining);
  show('disconnect', !!selected && !adding && !joining);
  show('add', all.length < 4);
  show('create', !!selected?.create && !!selected.models?.length);
  $('active').replaceChildren(...all.map((d) => new Option(d.label, d.key)));
  if (selected) $('active').value = selected.key;
  show('screen', !!selected?.screen && !adding && !joining);
  const stream = selected?.screen && !adding && !joining ? selected.stream : null;
  if ($('stream').srcObject !== stream) $('stream').srcObject = stream || null;
  renderReader();
  show('console', !!selected?.terminal && !adding && !joining);
  $('terminal').textContent = selected?.terminal?.text || '';
  $('console-label').textContent = '共享终端 · ' + (selected?.terminal?.id || '');
  if (!selected) {
    $('list').replaceChildren();
    return;
  }
  if (!current && !adding && !joining) draw();
}
function draw() {
  const filters = $('filters');
  filters.replaceChildren();
  for (
    const [id, text] of [['all', '全部'], ['attention', '等你处理'], ['active', '进行中'], ['chat', '助手'], [
      'worker',
      '工人',
    ]]
  ) {
    const b = node('button', text);
    b.setAttribute('aria-pressed', String(view === id));
    b.onclick = () => {
      view = id;
      draw();
    };
    filters.append(b);
  }
  const list = $('list');
  list.replaceChildren();
  const query = $('search').value.trim().toLowerCase();
  const rank = { attention: 0, active: 1, done: 2 };
  const items = [...computers.values()].flatMap((d) => d.feed.map((c) => ({ ...c, d }))).filter((c) =>
    (view === 'all' || c.phase === view || c.kind === view) &&
    [c.d.label, c.title, c.state].join(' ').toLowerCase().includes(query)
  );
  items.sort((a, b) => (rank[a.phase] ?? 3) - (rank[b.phase] ?? 3) || b.at - a.at);
  for (const c of items) {
    const row = node('button');
    row.dataset.alert = String(c.phase === 'attention');
    row.append(
      node('strong', c.title),
      node(
        'small',
        [c.d.label, c.kind === 'worker' ? '工人' : '助手', c.state, new Date(c.at).toLocaleString()].filter(Boolean)
          .join(' · '),
      ),
    );
    row.onclick = () => {
      if (!c.d.content) {
        note('电脑只共享了标题与状态。');
        return;
      }
      openThread(c.d, c.id, c.title, c.kind);
    };
    list.append(row);
  }
  if (!items.length) list.append(node('p', '当前没有匹配的对话。'));
}
function openThread(d, id, title, kind) {
  clearDetails();
  selected = d;
  current = id;
  show('detail', true);
  show('attach', kind !== 'worker');
  show('route', id === 'new');
  $('title').textContent = title;
  if (id === 'new') {
    d.choices = d.models.slice();
    $('models').replaceChildren(...d.choices.map((m, i) => new Option(m.label, String(i))));
    show('compose', true);
    send(d, { type: 'new' });
  } else send(d, { type: 'open', id });
  render();
  globalThis.scrollTo(0, 0);
}
async function copyCode(value) {
  try {
    await navigator.clipboard.writeText(value);
    note('已复制。');
  } catch {
    const field = $('copy-text');
    field.value = value;
    $('copy-fallback').showModal();
    field.select();
  }
}
$('copy-end').onclick = () => $('copy-fallback').close();
$('copy-fallback').onclose = () => {
  $('copy-text').value = '';
};
function details(d, m) {
  if (d !== selected || m.id !== current) return;
  note(d.label + ' · ' + (m.busy ? '正在生成…' : d.reply ? '可核对后回复' : '可查看正文'));
  $('title').textContent = m.title;
  const area = $('messages');
  area.replaceChildren();
  for (const msg of m.messages) {
    const bubble = node('article');
    bubble.className = msg.role;
    if (msg.role !== 'user') bubble.append(node('small', [msg.author, msg.status].filter(Boolean).join(' · ')));
    if (msg.role === 'user') bubble.append(node('div', msg.text));
    else {
      const body = _deskFormat.markdown(msg.text, copyCode);
      for (const link of body.querySelectorAll('a')) {
        const show = node('button', link.textContent);
        show.className = 'source-link';
        show.title = link.href;
        show.onclick = () => copyCode(link.href);
        link.replaceWith(show);
      }
      bubble.append(body);
    }
    area.append(bubble);
  }
  show('compose', m.canReply && d.reply);
  $('options').replaceChildren();
  for (const choice of m.ask?.choices || []) {
    const b = node('button', choice);
    b.onclick = () => {
      $('text').value = choice;
      $('text').focus();
    };
    $('options').append(b);
  }
}
function received(d, m) {
  if (d.closed) return;
  if (m.type === 'part') {
    if (m.body.length > 12000 || d.buffer.length + m.body.length > 260000) return finish(d);
    d.buffer += m.body;
    if (m.more) return;
    const body = JSON.parse(d.buffer);
    d.buffer = '';
    if (body.type !== 'part') received(d, body);
    return;
  }
  if (m.type === 'error') {
    if (d === selected || d === joining) {
      note(m.message);
      $('send').disabled = false;
      $('confirm').close();
      proposal = null;
    }
    return;
  }
  if (m.type === 'accepted' && d === joining && d.code) {
    clearTimeout(d.timer);
    resetPair();
    clearDetails();
    selected = d;
    d.content = !!m.content;
    d.reply = !!m.reply;
    d.create = !!m.create;
    d.project = m.project || '';
    d.label = m.label || '我的电脑';
    computers.set(d.key, d);
    render();
    note(d.label + ' · ' + (d.reply ? '可核对后回复' : d.content ? '可查看正文' : '仅共享进度'));
    return;
  }
  if (!computers.has(d.key)) return;
  if (m.type === 'feed') {
    for (const t of m.feed) {
      const prev = d.previous.get(t.id);
      if (
        prev && prev !== t.phase && ['attention', 'done'].includes(t.phase) &&
        globalThis.Notification?.permission === 'granted'
      ) {
        try {
          new Notification(t.phase === 'attention' ? '有任务等待处理' : '任务已完成', {
            body: d.label + ' · ' + t.title,
            tag: d.key + t.id,
          });
        } catch { /* Not all mobile browsers can show background notifications. */ }
      }
    }
    d.previous = new Map(m.feed.map((c) => [c.id, c.phase]));
    d.feed = m.feed;
    d.models = m.models || [];
    render();
  } else if (m.type === 'detail') details(d, m);
  else if (m.type === 'screen') {
    d.screen = m.show;
    render();
  } else if (m.type === 'reader') {
    d.reader = m.title ? m : null;
    renderReader();
  } else if (m.type === 'terminal') {
    d.terminal = m.id ? m : null;
    render();
  } else if (m.type === 'preview' && d === selected && m.id === current) {
    proposal = m.serial;
    $('target').textContent = [d.label, ...m.target].join('\n');
    $('body').textContent = m.details;
    show('check-photo', m.photo && !!photo);
    if (m.photo && photo) $('check-photo').src = 'data:image/jpeg;base64,' + photo;
    $('send').disabled = false;
    $('confirm').showModal();
  } else if (m.type === 'sent' && d === selected) {
    $('confirm').close();
    current = m.id;
    $('text').value = '';
    clearPhoto();
    show('route', false);
    show('compose', false);
    note('已发送，等待回复…');
    send(d, { type: 'refresh' });
  }
}
function iceReady(pc) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 4500);
    pc.onicegatheringstatechange = () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(timer);
        resolve();
      }
    };
  });
}
async function join() {
  const name = $('name').value.trim() || '移动设备';
  const input = $('manual').hidden ? initial : $('invite').value.trim();
  const offline = input.startsWith('wo1.offer.');
  if (!input) throw new Error('请先粘贴电脑邀请。');
  if (!globalThis.RTCPeerConnection || !globalThis.isSecureContext) {
    throw new Error('请使用支持 WebRTC 的安全浏览器或随身应用。');
  }
  const config = _rtc.config($('ice').value, $('ice-user').value, $('ice-key').value);
  $('ice-key').value = '';
  const pc = new RTCPeerConnection(config);
  const d = joining = { key: crypto.randomUUID(), pc, feed: [], previous: new Map(), buffer: '' };
  $('join').disabled = true;
  show('cancel-join', true);
  note('正在与电脑建立连接…');
  d.timer = setTimeout(() => finish(d), offline ? 300000 : 120000);
  let offer, claim, token;
  if (offline) offer = await _rtc.unpack('offer', input);
  else {
    if ($('manual').hidden) token = input;
    else {
      const url = new URL(input);
      if (url.origin !== location.origin || !/^https?:$/.test(location.protocol)) {
        throw new Error('请直接打开新邀请链接，或使用离线配对。');
      }
      token = url.hash.slice(1);
    }
    if (!/^[a-f0-9-]{36}$/.test(token)) throw new Error('请使用有效邀请链接。');
    ({ offer, claim } = await signal({ token }));
  }
  if (d.closed) return;
  pc.ontrack = (e) => {
    d.stream = new MediaStream([e.track]);
    if (selected === d) render();
  };
  pc.ondatachannel = (e) => {
    if (d.closed || d.channel) {
      e.channel.close();
      return;
    }
    const ch = d.channel = e.channel;
    const verify = async () => {
      d.code = await _rtc.code(pc);
      if (d.closed) return;
      $('digits').textContent = d.code;
      show('code', true);
      show('response', false);
      show('join', false);
      note('请核对电脑上的六位数，再在电脑上确认。');
      send(d, { type: 'verify', name });
    };
    const open = () =>
      verify().catch(() => {
        finish(d);
        note('无法核对本次连接。');
      });
    if (ch.readyState === 'open') open();
    else ch.onopen = open;
    ch.onclose = () => finish(d);
    ch.onmessage = (e) => {
      try {
        received(d, JSON.parse(e.data));
      } catch {
        finish(d);
      }
    };
  };
  pc.onconnectionstatechange = () => {
    if (['failed', 'closed'].includes(pc.connectionState)) finish(d);
  };
  await pc.setRemoteDescription({ type: 'offer', sdp: offer });
  await pc.setLocalDescription(await pc.createAnswer());
  await iceReady(pc);
  if (d.closed) return;
  if (offline) {
    $('answer').value = await _rtc.pack('answer', pc.localDescription.sdp);
    show('response', true);
    show('join', false);
    show('manual', false);
    show('advanced', false);
    note('请把手机应答粘贴回发出邀请的电脑。');
  } else await signal({ token, claim, answer: pc.localDescription.sdp });
  $('invite').value = '';
}
async function picture() {
  const file = $('photo').files[0];
  if (!file) return;
  const id = ++serial;
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 12 * 1024 * 1024) {
    throw new Error('请选择 12 MB 以内的 JPG、PNG 或 WebP。');
  }
  const bitmap = await createImageBitmap(file);
  try {
    if (id !== serial) return;
    const canvas = node('canvas'), k = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * k));
    canvas.height = Math.max(1, Math.round(bitmap.height * k));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL('image/jpeg', .82);
    if (data.length > 1400000) throw new Error('图片过大，请选择较小的照片。');
    photo = data.split(',')[1];
    $('thumbnail').src = data;
    show('thumbnail', true);
    show('remove', true);
    note('预览时照片会先传到当前电脑，核对后才交给模型。');
  } finally {
    bitmap.close();
  }
}
async function preview() {
  const d = selected, id = current, text = $('text').value.trim();
  if (!text || !d || !id) return;
  const value = photo;
  if (!$('attach').hidden) {
    send(d, { type: 'photo', reset: true, id });
    for (let i = 0; i < value.length; i += 12000) {
      if (d !== selected || id !== current || value !== photo) throw new Error('对话或照片已改变。');
      if (d.channel.bufferedAmount > 500000) await new Promise((resolve) => setTimeout(resolve, 100));
      send(d, { type: 'photo', id, part: value.slice(i, i + 12000), more: i + 12000 < value.length });
    }
  }
  const route = id === 'new' ? d.choices[Number($('models').value)] : null;
  send(d, { type: 'preview', id, text, provider: route?.provider, model: route?.model });
}
$('join').onclick = () =>
  join().catch((e) => {
    if (joining) finish(joining);
    note(e.message);
    $('join').disabled = false;
  });
$('cancel-join').onclick = () => {
  if (joining) finish(joining);
  else {
    resetPair();
    show('pair', false);
    render();
  }
};
$('copy-answer').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('answer').value);
    note('应答已复制，请在电脑上粘贴。');
  } catch {
    $('answer').select();
    note('已选中，请复制。');
  }
};
$('disconnect').onclick = () => finish(selected);
$('refresh').onclick = () => {
  for (const d of computers.values()) send(d, { type: 'refresh' });
};
$('back').onclick = () => {
  send(selected, { type: 'back' });
  clearDetails();
  render();
};
$('active').onchange = () => select(computers.get($('active').value));
$('search').oninput = draw;
$('create').onclick = () =>
  openThread(selected, 'new', selected.project ? '新对话 · ' + selected.project : '新建对话', 'chat');
$('add').onclick = () => {
  resetPair();
  adding = true;
  render();
  show('cancel-join', true);
  $('invite').focus();
};
$('pick').onclick = () => $('photo').click();
$('photo').onchange = () =>
  picture().catch((e) => {
    clearPhoto();
    note(e.message);
  });
$('remove').onclick = clearPhoto;
$('preview').onclick = async () => {
  $('preview').disabled = true;
  try {
    await preview();
  } catch (e) {
    note(e.message);
  } finally {
    $('preview').disabled = false;
  }
};
$('cancel').onclick = () => {
  proposal = null;
  $('confirm').close();
};
$('send').onclick = () => {
  if (!proposal) return;
  $('send').disabled = true;
  send(selected, { type: 'confirm', serial: proposal });
  proposal = null;
};
$('full').onclick = () => {
  if ($('stream').requestFullscreen) $('stream').requestFullscreen();
  else $('stream').webkitEnterFullscreen?.();
};
$('pip').hidden = !document.pictureInPictureEnabled;
$('pip').onclick = () => $('stream').requestPictureInPicture().catch(() => note('当前不支持画中画。'));
$('notify').hidden = !globalThis.Notification;
$('notify').onclick = async () => {
  const granted = await Notification.requestPermission();
  note(granted === 'granted' ? '本机提醒已开启，保持页面连接。' : '未获得通知权限。');
};
addEventListener('pagehide', () => {
  for (const d of computers.values()) finish(d);
  if (joining) finish(joining);
});

let displayedPage;
function renderReader() {
  const d = selected, web = d?.reader;
  show('web', !!web && !adding && !joining);
  if (displayedPage === web) return;
  displayedPage = web;
  $('site').textContent = web ? '网页 · ' + web.title : '共享网页';
  $('web-copy').textContent = web?.text || '';
  $('web-image').removeAttribute('src');
  show('web-image', !!web?.image);
  if (web?.image) $('web-image').src = 'data:image/jpeg;base64,' + web.image;
  $('web-links').replaceChildren();
  show('web-controls', !!web?.control);
  if (!web?.control) return;
  const move = (arg) => {
    if (d === selected && d.reader === web && d.channel.readyState === 'open') {
      send(d, { type: 'reader', revision: web.revision, ...arg });
    }
  };
  $('prev-screen').onclick = () => move({ mode: 'scroll', delta: -1 });
  $('next-screen').onclick = () => move({ mode: 'scroll', delta: 1 });
  for (const entry of web.links) {
    const b = node('button');
    b.append(node('strong', entry.title), node('small', entry.url));
    b.onclick = () => move({ mode: 'link', index: entry.index });
    $('web-links').append(b);
  }
}
