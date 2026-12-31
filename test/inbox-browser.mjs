// Manual end-to-end check: NODE_PATH="$(npm root -g)" node test/inbox-browser.mjs [screenshot directory]
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { once } from 'node:events';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const audit = process.env.WO_A11Y ? require('@axe-core/playwright').default : null;
const artifacts = process.argv[2] && resolve(process.argv[2]);
if (artifacts) mkdirSync(artifacts, { recursive: true });
const home = mkdtempSync(join(tmpdir(), 'wo-e2e-'));
const host = spawn('deno', ['run', '--no-config', '-A', 'test/inbox-browser-host.ts', '--projects'], {
  cwd: new URL('..', import.meta.url),
  env: { ...process.env, DS_WORKERS_HOME: home },
  stdio: ['pipe', 'pipe', 'inherit'],
});
const closed = once(host, 'exit');
let browser;
try {
  const lines = createInterface({ input: host.stdout });
  const [url] = await Promise.race([
    once(lines, 'line'),
    closed.then(() => {
      throw new Error('Test host exited early');
    }),
  ]);
  assert(new URL(url).hostname === '127.0.0.1');
  browser = await chromium.launch({ channel: process.env.WO_BROWSER || 'chrome', headless: true });
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 930 },
    locale: 'zh-CN',
    colorScheme: 'light',
  });
  const p = await ctx.newPage();
  const issues = [];
  p.on('pageerror', (e) => issues.push(e.message));
  p.on('console', (m) => {
    if (m.type() === 'error') issues.push(m.text().split('#')[0]);
  });
  p.on('response', (r) => {
    if (r.status() >= 400) issues.push([new URL(r.url()).pathname, r.status()]);
  });
  p.setDefaultTimeout(30000);
  const locator = (id) => p.locator('#desk-' + id);
  const button = (name) => p.getByRole('button', { name, exact: true });
  const click = (name) => button(name).first().click();
  const sheet = locator('sheet'), fields = sheet.locator('input[type=text],textarea');
  const accept = async (close = true) => {
    await sheet.locator('#desk-sheet-actions .desk-primary').click();
    if (close) await sheet.waitFor({ state: 'hidden' });
  };
  const snap = async (name) => {
    if (!artifacts) return;
    await p.mouse.move(1, 1);
    await locator('status').waitFor({ state: 'hidden' });
    await p.screenshot({ path: join(artifacts, name + '.png') });
  };
  const check = async (name) => {
    await p.locator('#desk').evaluate(async (d) => {
      await Promise.allSettled(
        d.getAnimations({ subtree: true }).filter((a) => a.effect?.getTiming().iterations === 1).map((a) => a.finished),
      );
    });
    const overflow = await p.locator('#desk').evaluate((d) =>
      [...d.querySelectorAll(
        '#desk-body,.desk-shell,.desk-main,.desk-project-layout,.desk-compose-actions,.desk-aside,.desk-top,.desk-directory,#desk-sheet-body',
      )].filter((e) => e.clientWidth && e.scrollWidth > e.clientWidth + 1).map((e) => e.id || e.className)
    );
    assert.deepEqual(overflow, [], name);
    if (audit) {
      const result = await new audit({ page: p }).include('#desk').withTags([
        'wcag2a',
        'wcag2aa',
        'wcag21a',
        'wcag21aa',
      ])
        .analyze();
      if (result.violations.length) {
        issues.push([
          name,
          result.violations.map((r) => [r.id, r.nodes.map((n) => n.target).slice(0, 3), r.nodes[0].failureSummary]),
        ]);
      }
    }
  };
  const openPrimary = async () => {
    await locator('pins').getByRole('button', { name: '光谱分析与数据复核', exact: true }).press('Enter');
    try {
      await p.locator('#desk[data-view=project]').waitFor();
      await p.locator('.desk-project-chats button').first().waitFor();
    } catch (error) {
      const status = await p.locator('#desk').evaluate((element) => ({
        view: element.dataset.view,
        mode: element.dataset.mode,
        title: document.querySelector('.desk-project-head h1')?.textContent,
        rows: document.querySelectorAll('.desk-project-chats button').length,
        hint: document.querySelector('.desk-project-chats .desk-note')?.textContent,
        status: document.querySelector('#desk-status')?.textContent?.slice(0, 100),
      }));
      console.error('Project navigation', JSON.stringify(status));
      throw error;
    }
  };
  await p.goto(url);
  await p.locator('.desk-tile').first().waitFor();
  assert.equal(await p.locator('.desk-tile').count(), 6);
  assert.equal(await p.locator('#glass-stage canvas').count(), 0);
  await check('directory');
  await snap('projects');
  await p.getByRole('searchbox', { name: '搜索项目', exact: true }).fill('核磁');
  assert.equal(await p.locator('.desk-tile').count(), 1);
  await openPrimary();
  await check('project');
  await snap('project-home');
  await click('看板');
  await p.locator('.desk-kanban').waitFor();
  assert.equal(await p.locator('.desk-task-card').count(), 4);
  await snap('project-board');
  await p.getByRole('combobox', { name: '移动任务 检查原始峰表' }).selectOption('doing');
  await p.locator('[data-lane=doing]').getByText('检查原始峰表').waitFor();
  await click('提示词');
  await p.locator('.desk-section-content .desk-entries button').first().click();
  await click('使用提示词');
  await fields.first().fill('样品 A');
  await accept();
  assert.match(await locator('message').inputValue(), /核对 样品 A/);
  await locator('message').fill('');
  const find = p.getByRole('searchbox', { name: '搜索项目知识' });
  await find.fill('CDCl3');
  await p.locator('.desk-excerpt').waitFor();
  assert.equal(await p.locator('.desk-docs-list button').count(), 1);
  await find.fill('');
  await p.locator('.desk-docs-list').getByText('原始峰表.csv').click();
  const mode = sheet.getByRole('combobox', { name: '数据视图' });
  for (const value of ['bar', 'line', 'scatter']) {
    await mode.selectOption(value);
    assert.equal(await sheet.locator('[data-selected]').count(), 12);
  }
  await mode.selectOption('line');
  await sheet.getByRole('slider').press('End');
  assert.match(await sheet.locator('output').innerText(), /10\.1/);
  await snap('project-chart');
  await click('关闭对话框');
  await click('对话');
  await p.locator('.desk-project-chats button').first().click();
  await p.locator('.desk-question').waitFor();
  assert.equal(await p.locator('.desk-rich table tr').count(), 4);
  await check('chat');
  await snap('project-chat');
  await click('检查溶剂峰');
  await click('取消引用');
  await click('添加附件或引用资料');
  await click('加入待发列表');
  await sheet.waitFor({ state: 'hidden' });
  await click('待发 1');
  await sheet.getByText('检查溶剂峰', { exact: true }).click();
  assert.equal(await locator('message').inputValue(), '检查溶剂峰');
  await locator('message').fill('');
  await click('移动到项目');
  await sheet.getByText('计算化学读书会', { exact: true }).click();
  await accept();
  await locator('parent').getByText('计算化学读书会').waitFor();
  await click('移动到项目');
  await sheet.getByText('光谱分析与数据复核', { exact: true }).click();
  await accept();
  await locator('parent').click();
  await p.locator('.desk-project-layout').waitFor();
  await locator('theme').click();
  await check('dark');
  await snap('project-dark');
  await locator('theme').click();
  for (const width of [1024, 768, 390, 320]) {
    await p.setViewportSize({ width, height: 850 });
    await check('project-' + width);
    if (width === 390) await snap('project-phone');
    await p.locator('.desk-project-chats button').first().click();
    await p.locator('.desk-question').waitFor();
    await check('chat-' + width);
    await locator('parent').click();
    await p.locator('.desk-project-chats button').first().waitFor();
  }
  await p.setViewportSize({ width: 1440, height: 930 });
  await click('更多项目操作');
  await click('导出项目资料');
  const [download] = await Promise.all([p.waitForEvent('download'), accept()]);
  const file = await download.path();
  const bundle = JSON.parse(readFileSync(file, 'utf-8'));
  assert.equal(bundle.memory, '');
  assert(!('repo' in bundle));
  await locator('projects').click();
  await click('导入');
  await sheet.locator('input[type=file]').setInputFiles(file);
  await accept(false);
  await sheet.getByText('核对项目副本', { exact: true }).waitFor();
  await accept();
  await p.locator('.desk-project-head h1').getByText(/副本/).waitFor();
  assert.match(await p.locator('.desk-knowledge').innerText(), /已启用 0 份/);
  await click('更多项目操作');
  await click('归档项目');
  await accept();
  await button('恢复项目').waitFor();
  assert(await locator('compose').isHidden());
  await click('恢复项目');
  await locator('message').waitFor();
  await locator('add-project').click();
  await fields.first().fill('独立端到端测试');
  await accept();
  await click('编辑项目指令');
  await fields.first().fill('仅使用本轮资料。');
  await accept();
  if (process.env.WO_OCR) {
    await click('上传文件');
    await sheet.locator('input[type=file]').setInputFiles(resolve('docs/images/project-phone.png'));
    await accept(false);
    await sheet.getByText('核对提取结果', { exact: true }).waitFor({ timeout: 50000 });
    assert.match(await sheet.locator('textarea').inputValue(), /COSY/);
    await sheet.locator('textarea').fill('已核对图片文字');
    await accept();
    await p.locator('.desk-docs-list').getByText('project-phone.png').waitFor();
  }
  await click('上传文件');
  await sheet.locator('input[type=file]').setInputFiles({
    name: 'test.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('knowledge-preview-marker'),
  });
  await accept();
  await locator('message').fill('检查本次样本');
  await locator('route').click();
  await sheet.locator('select').nth(1).selectOption('fixture');
  await sheet.locator('input[type=text]').nth(1).fill('fast');
  await accept();
  await locator('message').press('Control+Enter');
  await sheet.getByText('确认发送', { exact: true }).waitFor();
  const preview = await sheet.innerText();
  assert.match(preview, /仅使用本轮资料/);
  assert.match(preview, /knowledge-preview-marker/);
  if (process.env.WO_OCR) assert.match(preview, /已核对图片文字/);
  assert.match(preview, /工人 · fixture/);
  assert.doesNotMatch(preview, /not-for-preview/);
  await accept();
  await p.locator('.desk-answer .desk-rich').getByText(/fixture false deny fast high/).waitFor({ timeout: 25000 });
  await locator('new').click();
  await p.locator('.desk-home').waitFor();
  await check('new chat');
  await locator('fold').click();
  assert(await p.locator('.desk-aside').isHidden());
  await p.keyboard.press('Control+k');
  assert(await p.locator('.desk-aside').isVisible());
  await locator('board').click();
  await p.locator('#desk[open]').waitFor({ state: 'hidden' });
  await p.locator('body.glass-runs-ready').waitFor({ state: 'attached' });
  await snap('worker-panel');
  await locator('open-projects').click();
  await p.locator('.desk-directory').waitFor();
  await openPrimary();
  assert(await locator('message').isVisible());
  await locator('board').click();
  await locator('open').click();
  await p.locator('.desk-home').waitFor();
  assert(await locator('message').isVisible());
  await p.close();
  const sandbox = await ctx.newPage();
  const parent = new URL('/test-host', url).href,
    app = new URL('/test-app', url).href,
    stream = new URL('/test-call', url).href;
  const waiting = new Map();
  lines.on('line', (wire) => {
    const { id, reply } = JSON.parse(wire);
    waiting.get(id)?.(reply);
    waiting.delete(id);
  });
  await sandbox.route(stream, async (route) => {
    const request = route.request().postDataJSON();
    const reply = await new Promise((resolve) => {
      waiting.set(request.id, resolve);
      host.stdin.write(JSON.stringify(request) + '\n');
    });
    await route.fulfill({ json: reply });
  });
  await sandbox.route(
    parent,
    (r) =>
      r.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><style>body{margin:0}iframe{width:100%;height:100%;position:fixed;border:0}</style>' +
          '<iframe title="Host" sandbox="allow-scripts" src="/test-app"></iframe><script>' +
          'const w=document.querySelector("iframe").contentWindow;addEventListener("message",async e=>{' +
          ' const m=e.data;if(e.source!==w||m.id===undefined)return;let result;' +
          ' if(m.method==="ui/initialize")result={protocolVersion:m.params.protocolVersion,hostInfo:{name:"test",version:"1"},hostCapabilities:{serverTools:{}},hostContext:{theme:"dark"}};' +
          ' else if(m.method==="tools/call"&&m.params.name==="panel_request"){' +
          ' const reply=await fetch("/test-call",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({id:m.id,...m.params.arguments})});' +
          ' result={content:[],structuredContent:await reply.json()};}else return;' +
          ' w.postMessage({jsonrpc:"2.0",id:m.id,result},"*");});</script>',
      }),
  );
  await sandbox.route(
    app,
    (r) =>
      r.fulfill({
        contentType: 'text/html',
        path: join(home, 'sandbox.html'),
        headers: {
          'content-security-policy':
            "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; form-action 'none'",
        },
      }),
  );
  sandbox.on('pageerror', (e) => issues.push(e.message));
  await sandbox.setViewportSize({ width: 390, height: 850 });
  await sandbox.goto(parent);
  const frame = sandbox.frameLocator('iframe');
  await frame.locator('#desk-open-projects').click();
  await frame.locator('.desk-tile').getByText('光谱分析与数据复核', { exact: true }).click();
  await frame.locator('.desk-context-toggle').click();
  await frame.getByRole('button', { name: '编辑项目指令' }).click();
  await frame.locator('#desk-sheet textarea').fill('嵌入式侧栏测试');
  await frame.locator('#desk-sheet-actions .desk-primary').click();
  await frame.locator('.desk-knowledge').getByText('嵌入式侧栏测试').waitFor({ timeout: 7000 });
  assert.equal(await frame.locator('html').getAttribute('data-theme'), 'dark');
  await sandbox.close();
  assert.deepEqual(issues, []);
  console.log(
    'Browser checks passed for project navigation, documents, charts, queue, moves, import, archive and ACP dispatch.',
  );
} finally {
  await browser?.close();
  host.stdin.end();
  await closed;
  rmSync(home, { recursive: true, force: true });
}
