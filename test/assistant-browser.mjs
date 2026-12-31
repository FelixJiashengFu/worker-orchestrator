import { execFileSync, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { once } from 'node:events';

const require = createRequire(new URL('./browser/package.json', import.meta.url));
const { chromium } = require('playwright');
const audit = process.env.WO_A11Y ? require('@axe-core/playwright').default : null;
const artifacts = process.argv[2] && resolve(process.argv[2]);
if (artifacts) mkdirSync(artifacts, { recursive: true });
const home = mkdtempSync(join(tmpdir(), 'wo-e2e-'));
const host = spawn('deno', ['run', '--no-config', '-A', 'test/inbox-browser-host.ts', '--assistant'], {
  cwd: new URL('..', import.meta.url),
  env: { ...process.env, DS_WORKERS_HOME: home },
  stdio: ['pipe', 'pipe', 'inherit'],
});
const closed = once(host, 'exit');
let browser, p, phone;
const issues = [];
function watch(page) {
  page.setDefaultTimeout(30000);
  page.on('pageerror', (e) => issues.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') issues.push(m.text().split('#')[0].slice(0, 200));
  });
  page.on('response', (r) => {
    if (r.status() >= 400) issues.push([new URL(r.url()).pathname, r.status()]);
  });
}
const by = (target, name) => target.getByRole('button', { name, exact: true }).first();
const desk = (id) => p.locator('#desk-' + id);
const click = (name) => by(p.locator('#desk'), name).click();
const save = async (close = true) => {
  await desk('sheet-actions').locator('.desk-primary').click();
  if (close) await desk('sheet').waitFor({ state: 'hidden' });
};
async function snap(target, name) {
  if (!artifacts) return;
  if (target === p) await desk('status').waitFor({ state: 'hidden' });
  await target.mouse.move(1, 1);
  await target.screenshot({ path: join(artifacts, name + '.png') });
}
async function check(target, name, a11y = true) {
  const overflow = await target.evaluate(() =>
    [...(document.querySelector('#desk') || document).querySelectorAll(
      '#desk-body,.desk-shell,.desk-main,.desk-aside,.desk-top,.desk-ai-home,.desk-direct-box,.desk-direct-footer,.desk-directory,.desk-project-layout,#desk-ai-foot,#desk-sheet-body,main,header',
    )].filter((n) => n.clientWidth && n.scrollWidth > n.clientWidth + 2).map(
      (n) => [n.id || n.className || n.tagName, n.clientWidth, n.scrollWidth],
    )
  );
  if (overflow.length) issues.push([name, overflow]);
  if (audit && a11y) {
    const builder = new audit({ page: target }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']);
    if (target === p) builder.include('#desk');
    const result = await builder.analyze();
    for (const e of result.violations) {
      issues.push([
        name,
        e.id,
        e.nodes.slice(0, 3).map((n) => n.target),
        e.nodes[0].failureSummary,
      ]);
    }
  }
}
async function manual(secondary, label, canReply) {
  const box = secondary.locator('.desk-pair-card').last();
  await by(secondary, '离线配对').click();
  await box.locator('textarea').first().waitFor();
  const invite = await box.locator('textarea').first().inputValue();
  await phone.locator('#invite').waitFor();
  await phone.locator('#invite').fill(invite).catch(() => {
    throw new Error('Cannot fill the one-time offer');
  });
  await by(phone, '请求配对').click();
  await phone.locator('#answer').waitFor();
  await box.locator('textarea').last().fill(await phone.locator('#answer').inputValue()).catch(() => {
    throw new Error('Cannot fill the one-time answer');
  });
  await by(box, '核对连接').click();
  await acceptConnection(box, label, canReply);
}
async function acceptConnection(box, label, canReply) {
  await box.locator('.desk-pair-code').waitFor({ timeout: 20000 });
  await phone.locator('#digits').waitFor();
  assert.equal(await phone.locator('#digits').textContent(), await box.locator('.desk-pair-code').textContent());
  if (canReply) {
    assert.equal(await phone.locator('#list button').count(), 0);
    await box.locator('select').first().selectOption('reply');
    await box.locator('input[type=checkbox]').check();
  }
  await box.getByLabel('在手机上显示的电脑名称').fill(label);
  await by(box, '核对一致，允许连接').click();
  await phone.locator('#feed').waitFor();
  await phone.locator('#list button').filter({ hasText: label }).first().waitFor();
}
try {
  const reader = createInterface({ input: host.stdout });
  const [line] = await Promise.race([
    once(reader, 'line'),
    closed.then(() => {
      throw new Error('Test host exited early');
    }),
  ]);
  const { url, base } = JSON.parse(line);
  assert.equal(new URL(url).hostname, '127.0.0.1');
  browser = await chromium.launch({ channel: process.env.WO_BROWSER || 'chrome', headless: true });
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 930 },
    locale: 'zh-CN',
    colorScheme: 'light',
    reducedMotion: 'reduce',
  });
  p = await ctx.newPage();
  watch(p);
  // Exercise the video path with a generated canvas. Never ask the OS to capture a real screen.
  await p.addInitScript(() => {
    if (globalThis.top !== globalThis) return;
    const canvas = document.createElement('canvas');
    canvas.width = 360;
    canvas.height = 200;
    const paint = canvas.getContext('2d');
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
      value: () => {
        paint.fillStyle = '#ab5230';
        paint.fillRect(0, 0, 360, 200);
        const stream = canvas.captureStream(2);
        const timer = setInterval(() => {
          if (!stream.active) clearInterval(timer);
          else paint.fillRect(0, 0, 5, 5);
        }, 250);
        return Promise.resolve(stream);
      },
    });
  });
  await p.goto(url);
  const sheet = desk('sheet'), input = desk('ai-input');
  await input.waitFor();
  assert.equal(await p.locator('#glass-stage canvas').count(), 0);
  await check(p, 'first run');
  await click('模型与连接');
  await click('添加服务');
  await sheet.locator('select').first().selectOption('custom');
  await sheet.getByLabel('API 根地址').fill(base);
  await sheet.getByLabel('显示名称').fill('本机演示');
  await save();
  await click('获取模型');
  await sheet.getByLabel('Review').check();
  await sheet.getByLabel('Notes').check();
  await save();
  await check(p, 'models');
  await click('Review');
  await input.waitFor();
  await desk('pins').getByText('光谱分析与数据复核').click();
  await p.locator('.desk-project-direct #desk-ai-input').waitFor();
  await input.fill('请整理样品 A 的谱图复核清单。');
  await check(p, 'project');
  await snap(p, 'assistant-project');
  await click('预览消息');
  await sheet.waitFor();
  assert.match(await sheet.textContent(), /400 MHz/);
  assert.doesNotMatch(await sheet.textContent(), /not-for-preview/);
  await check(p, 'preview');
  await save();
  await p.locator('.desk-answer .desk-rich').getByText(/400 MHz/).first().waitFor();
  await by(p, '从这里分支').waitFor();
  await p.locator('.desk-math-inline math').first().waitFor();
  await check(p, 'reply');
  await snap(p, 'assistant-reply');
  await click('在侧边编辑回复');
  const pane = desk('inspect');
  await by(pane, '编辑').click();
  await pane.getByLabel('编辑产物内容').fill(
    '## 核对摘要\n\n- 测量频率为 **400 MHz**。\n- 样品 A 使用 CDCl3，参考物为 TMS。',
  );
  await by(pane, '保存版本').click();
  await pane.getByText(/已保存 · 第 1 版/).waitFor();
  await by(pane, '预览').click();
  await pane.getByText('核对摘要').waitFor();
  await check(p, 'canvas');
  await snap(p, 'assistant-canvas');
  await click('收起产物工作区');
  await input.fill('给下一轮的问题');
  await click('助手待发列表');
  await save();
  assert.equal(await input.inputValue(), '');
  await click('助手待发列表');
  await sheet.getByText('给下一轮的问题', { exact: true }).click();
  await sheet.waitFor({ state: 'hidden' });
  assert.equal(await input.inputValue(), '给下一轮的问题');
  await input.fill('');
  await click('助手待发列表');
  await by(sheet, '从待发列表移除').click();
  await sheet.getByText('待发列表为空。').waitFor();
  await desk('sheet-close').click();
  await click('收藏回复');
  await by(p, '取消收藏回复').waitFor();
  await click('保存为个人记忆');
  await save();
  await click('管理助手对话');
  await sheet.getByLabel('对话名称').fill('样品 A 的复核清单');
  await save();
  await desk('parent').click();
  await p.locator('.desk-chat-line').first().waitFor();
  await input.fill('比较两种方式概括实验条件。');
  await desk('ai-route').click();
  await sheet.locator('select').first().selectOption('compare');
  await sheet.getByLabel(/Review/).check();
  await sheet.getByLabel(/Notes/).check();
  await save();
  await click('预览消息');
  await sheet.getByText(/将请求 2 个模型/).waitFor();
  await save();
  await p.locator('.desk-comparison .desk-answer .desk-rich').nth(1).waitFor();
  await check(p, 'compare');
  await snap(p, 'assistant-compare');
  await click('所有对话');
  await desk('body').getByRole('searchbox').fill('model:notes');
  await p.waitForFunction(() => document.querySelectorAll('#desk-body .desk-chat-line').length === 1);
  await click('备份和恢复对话');
  const [archive] = await Promise.all([p.waitForEvent('download'), save()]);
  assert.match(archive.suggestedFilename(), /wo-chats[.]json$/);
  await click('导入记录');
  const content =
    '{"type":"user","message":{"role":"user","content":"可见问题"}}\n{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"可见回复"},{"type":"thinking","thinking":"internal fixture"}]}}';
  await sheet.locator('input[type=file]').setInputFiles({
    name: 'history.jsonl',
    mimeType: 'text/plain',
    buffer: Buffer.from(content),
  });
  await save(false);
  await sheet.getByText('核对导入内容').waitFor();
  await save();
  await p.locator('.desk-answer').getByText('可见回复').waitFor();
  assert.doesNotMatch(await desk('body').innerText(), /internal fixture/);
  await click('编辑后另开分支');
  await desk('current').getByText(/分支/).waitFor();
  assert.equal(await input.inputValue(), '可见问题');
  await desk('new').click();
  await p.locator('.desk-ai-home #desk-ai-input').fill('MathML');
  await click('预览消息');
  await save();
  await p.locator('.desk-math-block math').waitFor();
  await p.locator('code .hljs-string').waitFor();
  await click('产物');
  await click('新增产物');
  await sheet.getByLabel('名称').fill('互动图例');
  await sheet.getByLabel('格式').fill('html');
  await sheet.getByLabel('正文').fill(
    '<h1>图例</h1><button style="padding:16px 36px" onclick="document.querySelector(`h1`).textContent=`已切换`">切换</button>',
  );
  await save();
  const row = p.locator('.desk-source-row').filter({ hasText: '互动图例' }).first();
  await by(row, '查看').click();
  await click('交互预览');
  await save(false);
  await p.locator('.desk-prototype[aria-busy="false"]').waitFor();
  const frame = p.frameLocator('.desk-prototype');
  const change = frame.getByRole('button', { name: '切换', exact: true });
  await change.press('Enter');
  await frame.getByRole('heading', { name: '已切换', exact: true }).waitFor();
  await click('重新加载');
  await frame.getByRole('heading', { name: '图例', exact: true }).waitFor();
  await change.click();
  await frame.getByRole('heading', { name: '已切换', exact: true }).waitFor();
  assert.equal(await p.locator('.desk-prototype').getAttribute('sandbox'), 'allow-scripts');
  await click('停止并关闭');
  await by(row, '编辑').click();
  await sheet.getByLabel('正文').fill('<h1>第二版</h1>');
  await save();
  await by(row, '查看').click();
  await click('版本历史');
  await sheet.getByText(/版本 1 ·/).click();
  await save();
  await click('今日动态');
  await p.locator('.desk-day-feed .desk-chat-line').first().waitFor();
  await check(p, 'today');
  await snap(p, 'assistant-today');
  await click('通用设置');
  await sheet.getByLabel('称呼').fill('Felix');
  await sheet.getByLabel('外观').selectOption('dark');
  await save();
  await p.reload();
  await input.waitFor();
  await desk('body').getByText(/，Felix/).waitFor();
  assert.equal(await p.locator('#desk').getAttribute('data-theme'), 'dark');
  await check(p, 'dark');
  await snap(p, 'assistant-dark');
  await click('通用设置');
  await sheet.getByLabel('称呼').fill('');
  await sheet.getByLabel('外观').selectOption('light');
  await save();
  await input.waitFor();
  await snap(p, 'assistant-home');
  await desk('pins').getByText('光谱分析与数据复核').click();
  await p.locator('.desk-chat-line').first().waitFor();
  await p.locator('.desk-chat-line').filter({ hasText: '样品 A 的复核清单' }).first().click();
  await p.locator('.desk-answer .desk-rich').first().waitFor();
  for (const width of [1024, 768, 390, 320]) {
    await p.setViewportSize({ width, height: 840 });
    await check(p, 'thread ' + width, width === 390);
  }
  await p.setViewportSize({ width: 1440, height: 930 });
  await click('连接其他设备');
  await click('邀请设备');
  const [paired] = await Promise.all([
    ctx.waitForEvent('page'),
    p.getByRole('link', { name: '在此电脑预览手机界面' }).click(),
  ]);
  phone = paired;
  watch(phone);
  await phone.setViewportSize({ width: 390, height: 844 });
  await by(phone, '请求配对').click();
  await acceptConnection(p.locator('.desk-pair-card').first(), '工作电脑', true);
  await phone.locator('#list button').filter({ hasText: '样品 A 的复核清单' }).first().click();
  await phone.locator('#messages article.assistant').first().waitFor();
  await phone.locator('#messages article.assistant math').first().waitFor();
  assert.match(await phone.locator('#messages article.assistant h4').first().innerText(), /复核清单/);
  assert.equal(await phone.locator('#messages strong').filter({ hasText: '400 MHz' }).count(), 1);
  await check(phone, 'phone');
  await snap(phone, 'assistant-phone');
  await phone.locator('#text').fill('收到。');
  await by(phone, '预览回复').click();
  await phone.locator('#confirm[open]').waitFor();
  await by(phone, '确认发送').click();
  await phone.waitForFunction(() => document.querySelectorAll('#messages article').length >= 4);
  await click('共享画面');
  await phone.waitForFunction(() => document.querySelector('#stream').videoWidth === 360);
  await click('停止共享');
  await phone.locator('#screen').waitFor({ state: 'hidden' });
  await click('断开设备');
  await phone.locator('#join').waitFor();
  assert.equal(await phone.locator('#messages article').count(), 0);
  await phone.close();
  const path = join(home, 'offline.html');
  execFileSync('python3', [
    '-B',
    '-c',
    'from bundle import html; import sys; open(sys.argv[1],"w",encoding="utf-8").write(html())',
    path,
  ], { cwd: new URL('../mobile', import.meta.url) });
  phone = await ctx.newPage();
  watch(phone);
  await phone.setViewportSize({ width: 390, height: 844 });
  await phone.goto(pathToFileURL(path).href);
  await manual(p, '主电脑', true);
  await phone.locator('#list button').filter({ hasText: '样品 A 的复核清单' }).first().click();
  await phone.locator('#messages article.assistant math').first().waitFor();
  await by(phone, '‹ 返回动态').click();
  await by(phone, '新建对话').click();
  await phone.locator('#photo').setInputFiles(resolve('server/mobile/icon-192.png'));
  await phone.locator('#thumbnail').waitFor();
  await phone.locator('#text').fill('核对照片');
  await by(phone, '预览回复').click();
  await phone.locator('#check-photo').waitFor();
  await by(phone, '确认发送').click();
  await phone.locator('#messages').getByText('已收到一张照片。').waitFor();
  await by(phone, '‹ 返回动态').click();
  await by(phone, '添加电脑').click();
  await phone.locator('#invite').fill('holding');
  await phone.locator('#active').evaluate((node) => {
    const observer = new MutationObserver(() => {
      node.dataset.renewed = 'yes';
      observer.disconnect();
    });
    observer.observe(node, { childList: true });
  });
  await click('立即同步');
  await phone.locator('#active[data-renewed=yes]').waitFor({ state: 'attached' });
  assert(await phone.locator('#invite').isVisible());
  assert.equal(await phone.locator('#invite').inputValue(), 'holding');
  const second = await ctx.newPage();
  watch(second);
  await second.goto(url);
  await by(second, '连接其他设备').click();
  await manual(second, '第二台', false);
  await phone.locator('#list button').filter({ hasText: '第二台' }).first().click();
  assert.match(await phone.locator('#status').innerText(), /只共享/);
  await second.close();
  await phone.waitForFunction(() => document.querySelectorAll('#active option').length === 1);
  await click('断开设备');
  await phone.locator('#join').waitFor();
  assert.equal(await phone.locator('#messages article').count(), 0);
  assert.equal(await phone.locator('#terminal').textContent(), '');
  assert.deepEqual(issues, []);
  console.log(
    'Assistant UI passed: direct project chat, comparison, memory, import, branch, artifacts, daily feed, preferences, paired video, photo, two-device access and disconnect.',
  );
} catch (e) {
  if (artifacts && p && !p.isClosed()) await p.screenshot({ path: join(artifacts, 'failure.png') });
  if (artifacts && phone && !phone.isClosed()) await phone.screenshot({ path: join(artifacts, 'failure-phone.png') });
  console.error(JSON.stringify(issues).slice(0, 3300));
  throw e;
} finally {
  await browser?.close();
  host.stdin.end();
  await closed;
  rmSync(home, { recursive: true, force: true });
}
