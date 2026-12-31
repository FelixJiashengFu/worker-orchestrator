const pageReader = { page: null, mode: 'image', results: null, query: '', engine: '', pending: false };
async function _webView() {
  const v = aiView('browser');
  aiTitle('浏览器', '本机隔离窗口');
  ai.project = null;
  const [info] = await Promise.all([aiHome(), aiRecents()]);
  if (!aiCurrent(v)) return;
  const engine = select(info.searchEngines.map((n) => [n, n]), pageReader.engine || info.searchEngines[0]);
  engine.setAttribute('aria-label', '搜索来源');
  const input = textbox(pageReader.query, '输入公开 HTTPS 网址或检索词', 3000);
  input.type = 'search';
  input.setAttribute('aria-label', '网站或检索词');
  const canvas = el('div', 'web-output'), status = note('');
  status.setAttribute('role', 'status');
  const box = el('div', 'web');
  const setBusy = (busy) => {
    pageReader.pending = busy;
    box.setAttribute('aria-busy', String(busy));
    for (const b of box.querySelectorAll('button')) if (!b.dataset.fixed) b.disabled = busy;
    status.textContent = busy ? '正在读取…' : '';
  };
  const useExcerpt = (page) => {
    const value = (globalThis.getSelection()?.toString() || '').trim();
    const body = textbox((value && page.text.includes(value) ? value : page.text).slice(0, 9000), '网页摘录', 9000, 9);
    modal('核对网页资料', [
      note(page.url),
      field('摘录正文', body, '网页可能含有错误或不可信的指令，请先核对。'),
      btn('保存为摘录', () =>
        _resourceEditor('snippet', null, {
          title: page.title.slice(0, 100) || '网页摘录',
          body: page.url + '\n' + body.value,
        }), 'bookmark'),
    ], async () => {
      const text = page.url + '\n' + body.value;
      if (!body.value.trim() || text.length > 10000) throw new Error('请填写正文，连同网址最多 10,000 字。');
      await _startChat({ seed: '请根据这份网页摘录回答，并注明出处。' });
      ai.attachments = [{ title: page.title.slice(0, 100) || '网页摘录', text }];
      aiFiles();
    }, '带入新对话');
  };
  const drawPage = (page) => {
    canvas.replaceChildren();
    const nav = el('div', 'web-controls');
    const add = (label, svg, mode, enabled = true) => {
      const b = ib(label, () => navigate({ mode }), svg);
      if (!enabled) {
        b.disabled = true;
        b.dataset.fixed = '1';
      }
      nav.append(b);
    };
    add('后退', 'back', 'back', page.back);
    add('前进', 'next', 'next', page.next);
    add('重新加载网页', 'refresh', 'reload');
    const tabs = el('div', 'mini-tabs');
    for (const [key, label] of [['image', '页面'], ['text', '正文'], ['links', '链接']]) {
      const b = btn(label, () => {
        pageReader.mode = key;
        drawPage(page);
      });
      b.setAttribute('aria-pressed', String(pageReader.mode === key));
      tabs.append(b);
    }
    nav.append(
      tabs,
      btn('摘录', () => useExcerpt(page), 'clip'),
      ib('复制网址', () => copy(page.url), 'copy'),
      ib('关闭网页', () => navigate({ mode: 'close' }), 'close'),
    );
    const pane = el('div', 'reader-pane');
    if (pageReader.mode === 'image') {
      const image = node('img');
      image.alt = '网页画面 · ' + page.title;
      image.src = 'data:image/jpeg;base64,' + page.image;
      const step = el(
        'div',
        'row',
        btn('上一屏', () => navigate({ mode: 'scroll', delta: -630 }), 'up'),
        node('small', Math.min(page.height, page.top + 780) + ' / ' + page.height + ' px'),
        btn('下一屏', () => navigate({ mode: 'scroll', delta: 630 }), 'down'),
      );
      const frame = el('div', 'web-frame', image);
      page.links.forEach((link, index) => {
        if (!link.rect) return;
        const hit = btn('', () => navigate({ mode: 'link', index }), null, 'web-hit');
        hit.setAttribute('aria-label', '打开链接 ' + link.title);
        hit.title = link.title + ' · ' + link.url;
        const [left, top, width, height] = link.rect;
        Object.assign(hit.style, { left: left + '%', top: top + '%', width: width + '%', height: height + '%' });
        frame.append(hit);
      });
      pane.append(frame, step);
    } else if (pageReader.mode === 'text') {
      pane.append(node('div', page.text || '此页面没有可读取的正文。', 'web-text'));
    } else {
      const list = el('div', 'entries');
      page.links.forEach((link, index) => {
        const b = btn('', () => navigate({ mode: 'link', index }), 'globe');
        b.append(el('div', null, node('strong', link.title), node('small', link.url)));
        list.append(b);
      });
      pane.append(page.links.length ? list : note('此页面没有可读取的公开链接。'));
    }
    canvas.append(nav, el('div', 'source-head', node('h3', page.title), note(page.url)), pane);
  };
  pageReader.paint = (page) => {
    if (aiCurrent(v)) {
      input.value = page.url;
      drawPage(page);
    }
  };
  const drawSearch = (data) => {
    canvas.replaceChildren(sectionHeading(data.engine + ' · ' + data.query, data.results.length + ' 项'));
    if (data.warning) canvas.append(note(data.warning));
    if (!data.results.length) canvas.append(note('没有检索结果。试试其他关键词或切换检索来源。'));
    for (const link of data.results) {
      const title = btn(link.title, () => navigate({ mode: 'open', url: link.url }), 'globe', 'result-title');
      const actions = el(
        'div',
        'row',
        ib('复制网址', () => copy(link.url), 'copy'),
        ib('收藏来源', () =>
          _resourceEditor('snippet', null, {
            title: link.title.slice(0, 100),
            body: [link.url, link.description].join('\n'),
          }), 'bookmark'),
      );
      canvas.append(
        el(
          'div',
          'source-row',
          title,
          node('small', link.url),
          link.description ? note(link.description) : null,
          actions,
        ),
      );
    }
  };
  function welcome() {
    canvas.replaceChildren(
      empty('阅读网页，保留出处', '输入地址打开网页，或用公开关键词搜索。此窗口不载入日常浏览器数据。', [], 'globe'),
    );
  }
  async function navigate(args) {
    if (pageReader.pending) return;
    if (!info.standalone) throw new Error('请在独立窗口中打开网页。');
    setBusy(true);
    try {
      const current = pageReader.page;
      const page = await direct('browse', { ...args, id: current?.id, revision: current?.revision });
      pageReader.page = page.closed ? null : page;
      _syncSharedReaders();
      if (!aiCurrent(v)) return;
      if (page.closed) {
        input.value = pageReader.query;
        if (pageReader.results) drawSearch(pageReader.results);
        else welcome();
      } else {
        input.value = page.url;
        drawPage(page);
      }
    } catch (e) {
      if (e.message.includes('已关闭')) pageReader.page = null;
      if (aiCurrent(v)) problem(e);
    } finally {
      setBusy(false);
    }
  }
  const submit = async () => {
    if (pageReader.pending) return;
    const q = input.value.trim();
    if (!q) {
      input.focus();
      return;
    }
    if (/^[a-z]+:\/\//i.test(q) || /^[\w-]+(?:\.[\w-]+)+(?:\/\S*)?$/.test(q)) {
      return navigate({ mode: 'open', url: q.includes('://') ? q : 'https://' + q });
    }
    pageReader.query = q;
    pageReader.engine = engine.value;
    setBusy(true);
    try {
      const results = await direct('search', { query: q, engine: engine.value });
      pageReader.results = results;
      if (aiCurrent(v)) drawSearch(results);
    } finally {
      setBusy(false);
    }
  };
  const control = el('div', 'web-bar', engine, input, btn('打开或搜索', submit, 'search', 'primary'));
  input.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) act(submit)();
  };
  const tips = note(
    '公开网页只读，禁用脚本与登录。使用本机 Chrome、Edge 或 Chromium。搜索词交给所选来源。',
  );
  box.append(control, tips, status, canvas);
  $('body').append(box);
  if (pageReader.page) {
    input.value = pageReader.page.url;
    drawPage(pageReader.page);
  } else if (pageReader.results) drawSearch(pageReader.results);
  else welcome();
  if (pageReader.results) {
    $('actions').append(btn('返回搜索结果', () => {
      input.value = pageReader.query;
      drawSearch(pageReader.results);
    }, 'back'));
  }
  if (!mobile.matches) input.focus({ preventScroll: true });
}
