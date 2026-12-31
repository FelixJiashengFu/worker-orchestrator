import { strict as assert } from "node:assert";
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(
  new URL("./browser/package.json", import.meta.url),
);
const { chromium } = require("playwright");
const browser = await chromium.launch({
  channel: process.env.WO_BROWSER || "chrome",
});
const out = process.argv[2];
if (out) mkdirSync(out, { recursive: true });
try {
  const page = await browser.newPage({ offline: true });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (/^https?:/.test(r.url())) errors.push(r.url());
  });
  await page.goto(pathToFileURL(resolve("dist/worker-schedule.html")).href);
  const text = (s) => page.locator(s).innerText();
  assert.equal(await text("#old"), "11");
  assert.equal(await text("#best"), "9");
  await page.evaluate(require("axe-core").source);
  const audit = async () => {
    const violations = await page.evaluate(async () =>
      (await globalThis.axe.run()).violations.map((
        v,
      ) => [v.id, v.nodes[0].target])
    );
    assert.deepEqual(violations, []);
  };
  await audit();
  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 920 });
    assert(
      await page.evaluate(() =>
        document.documentElement.scrollWidth <= innerWidth
      ),
      "overflow at " + width,
    );
    if (out && [1440, 390].includes(width)) {
      await page.screenshot({
        path: resolve(out, width + ".png"),
        fullPage: true,
      });
    }
  }
  await page.locator("#parallel").fill("1");
  assert.equal(await text("#best"), "12");
  await page.locator("#reset").click();
  await page.locator('input[aria-label="bench 优先级"]').fill("100");
  assert.equal(await text("#best"), "11");
  await page.locator('input[aria-label="bench 工作量"]').fill("3");
  assert.equal(await text("#old"), "8");
  await page.locator("#scenario").selectOption("shared");
  assert.equal(await text("#best"), "7");
  await page.locator("#scenario").selectOption("retry");
  assert.match(await text("#alerts"), /过期/);
  await page.locator("#edit").click();
  await audit();
  await page.keyboard.press("Escape");
  assert.equal(await page.evaluate(() => document.activeElement.id), "edit");
  await page.keyboard.press("Enter");
  await page.locator("#json").fill(
    '{"maxParallel":1,"tasks":[{"id":"x","dependsOn":["x"]}]}',
  );
  await page.locator("#apply").click();
  assert.match(await text("#invalid"), /cycle/);
  await page.locator("#json").fill(
    '{"maxParallel":1,"tasks":[{"id":"single","weight":18}]}',
  );
  await page.locator("#apply").click();
  assert.equal(await text("#best"), "18");
  const download = page.waitForEvent("download");
  await page.locator("#export").click();
  const data = await (await download).createReadStream();
  let contents = "";
  for await (const chunk of data) contents += chunk.toString();
  assert.equal(JSON.parse(contents).balanced.optimization.makespan, 18);
  assert.deepEqual(errors, []);
  console.log("Offline schedule comparison passed at 5 widths");
} finally {
  await browser.close();
}
