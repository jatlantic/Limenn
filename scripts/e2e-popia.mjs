// Live POPIA check in a real Chromium (CloakBrowser) with the built extension (dist/) loaded: South African
// property-management files (pii-data/…/property_manager_companies) with the task a property manager types, sent
// from the limenn workspace to claude.ai. Per scenario it checks:
//   1. no POPIA must-mask value (amounts excepted: they stay readable by default) leaves the browser — every
//      outgoing request and the message as it appears on the chat page;
//   2. the answer comes back with real values and no unresolved placeholders;
//   3. an Office file "made by the AI" (the placeholders of this conversation) is restored by the workspace.
//
//   node scripts/e2e-popia.mjs                      all scenarios below
//   node scripts/e2e-popia.mjs za_age_analysis-01   only ids containing the filter
//   node scripts/e2e-popia.mjs --keep-open
//
// Uses the logged-in profile in .cache/e2e-profile (log in to claude.ai once in the window if asked).
// Screenshots and restored files go to $E2E_OUT (default: .cache/e2e/popia).
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const cloakPath = process.env.CLOAKBROWSER_PATH ?? '/opt/homebrew/lib/node_modules/cloakbrowser/dist/index.js';
const { launchPersistentContext } = await import(cloakPath);
const JSZip = (await import('jszip')).default;

const root = resolve(import.meta.dirname, '..');
const data = resolve(root, 'pii-data/datasets/test_datasets/property_manager_companies');
const out = process.env.E2E_OUT ?? resolve(root, '.cache/e2e/popia');
mkdirSync(out, { recursive: true });
const filter = process.argv.slice(2).find((a) => !a.startsWith('--'));

// One Word, Excel and PDF document of each kind that carries the most personal data.
const SCENARIOS = ['za_letter_of_demand-01', 'za_lease_agreement-02', 'za_age_analysis-01', 'za_access_register-01', 'za_tenant_application-01', 'za_levy_statement-01'];
const manifest = JSON.parse(readFileSync(resolve(data, 'manifest.json'), 'utf8'));
const docs = SCENARIOS.filter((id) => !filter || id.includes(filter)).map((id) => manifest.find((d) => d.id === id));

// Must-mask under POPIA; amounts are kept readable by the default policy, so they are not counted as leaks.
const mustMask = (gold) => [...new Set(gold.filter((g) => g.mask.popia && g.type !== 'FINANCIAL').map((g) => g.text))];
const PH = /\[[A-Z_-]+-\d+(?:-[A-Z]+)?\]/g;

rmSync(resolve(root, (process.env.E2E_PROFILE ?? '.cache/e2e-profile') + '/Default/Service Worker'), { recursive: true, force: true });
const ctx = await launchPersistentContext({
  userDataDir: resolve(root, process.env.E2E_PROFILE ?? '.cache/e2e-profile'),
  headless: false,
  extensionPaths: [resolve(root, 'dist')],
  viewport: null,
  acceptDownloads: true,
  args: ['--window-size=1500,950'],
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });
const extId = new URL(sw.url()).host;
console.log('extension id', extId);

const panel = await ctx.newPage();
await panel.goto(`chrome-extension://${extId}/sidepanel.html`);
await panel.waitForFunction(() => document.querySelector('#model-text')?.textContent?.includes('ready'), null, { timeout: 600_000 });
console.log('models ready');

const login = await ctx.newPage();
await login.goto('https://claude.ai/new');
await login.waitForSelector('[data-testid="chat-input"]', { timeout: 300_000 });
const loggedIn = (await ctx.cookies('https://claude.ai')).some((c) => /sessionKey/.test(c.name));
console.log(`claude.ai: ${loggedIn ? 'logged in' : 'NOT logged in'}`);
await login.close();
if (!loggedIn) {
  console.log('Log in to claude.ai in this profile first (node scripts/e2e.mjs --workspace --login).');
  process.exit(1);
}

const outgoing = [];
ctx.on('request', (r) => {
  if (['POST', 'PUT', 'PATCH'].includes(r.method()) && /^https:/.test(r.url())) outgoing.push(r.postDataBuffer()?.toString('utf8') ?? '');
});

// --bar: type into the limenn bar that sits on top of claude.ai, as a user does there.
if (process.argv.includes('--bar')) process.exit(await runBar());

const ws = await ctx.newPage();
await ws.goto(`chrome-extension://${extId}/workspace.html`);
await ws.click('.sites button[data-site="claude"]');

async function runBar() {
  const page = await ctx.newPage();
  const rows = [];
  for (const d of docs) {
    const pii = mustMask([...d.gold, ...d.task.gold]);
    const row = { id: d.id, format: d.format, pii: pii.length, result: '', seconds: 0, leaksOut: [], leaksChat: [], placeholders: 0, unresolved: [], realInAnswer: 0, summary: '' };
    await page.goto('https://claude.ai/new');
    await page.waitForSelector('[data-testid="chat-input"]', { timeout: 120_000 });
    await page.waitForSelector('#limenn-bar-host', { state: 'attached', timeout: 30_000 });
    // The bar lives in a closed shadow root: drive it like a user, with clicks at its positions and the keyboard.
    const host = page.locator('#limenn-bar-host');
    let box = await host.boundingBox();
    if (!box || box.width < 300) {
      await host.click(); // collapsed to the "limenn" pill: open it
      await page.waitForTimeout(500);
      box = await host.boundingBox();
    }
    // First row (logo · text box · paperclip · minimise · Send), 26 px below the bar's top edge. The bar grows
    // downwards with chips and long text, so the file goes in first and the first row never moves.
    const at = (fx) => ({ x: box.x + box.width * fx, y: box.y + 26 });
    let p = at(0.795);
    let chooser = null;
    for (let i = 0; i < 4 && !chooser; i++) {
      await page.waitForTimeout(1000); // the bar settles after the page's own layout
      box = (await host.boundingBox()) ?? box;
      p = at(0.795);
      [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 4000 }).catch(() => null), page.mouse.click(p.x, p.y)]);
    }
    if (!chooser) {
      await page.screenshot({ path: `${out}/bar-${d.id}-0-no-chooser.png` });
      throw new Error(`${d.id}: the paperclip did not open a file chooser (see bar-${d.id}-0-no-chooser.png)`);
    }
    await chooser.setFiles(resolve(data, d.file));
    await page.waitForTimeout(500);
    p = at(0.41);
    await page.mouse.click(p.x, p.y);
    await page.keyboard.type(d.task.text, { delay: 2 });
    await page.waitForTimeout(800);
    await page.screenshot({ path: `${out}/bar-${d.id}-1-filled.png` });
    outgoing.length = 0;
    const t0 = Date.now();
    await page.keyboard.press('Enter');
    // Cleaning, then the message appears in the chat once sent.
    await page.waitForSelector('[data-testid="user-message"]', { timeout: 600_000 });
    row.summary = `cleaned + sent in ${Math.round((Date.now() - t0) / 1000)}s`;
    try {
      await page.waitForSelector('[data-is-streaming="false"]', { timeout: 300_000 });
      await page.waitForFunction(() => !document.querySelector('[data-is-streaming="true"]'), null, { timeout: 300_000 });
      await page.waitForTimeout(2500); // restoring the answer runs after streaming ends
      row.result = 'answered';
    } catch {
      row.result = 'no answer';
    }
    row.seconds = Math.round((Date.now() - t0) / 1000);
    const sent = outgoing.join('\n');
    row.leaksOut = pii.filter((v) => sent.includes(v));
    const msg = await page.$$eval('[data-testid="user-message"]', (els) => els.at(-1)?.innerText ?? '');
    row.leaksChat = pii.filter((v) => msg.includes(v));
    row.placeholders = new Set(msg.match(PH) ?? []).size;
    const answer = await page.$$eval('[data-is-streaming]', (els) => els.at(-1)?.innerText ?? '');
    row.unresolved = [...new Set(answer.match(PH) ?? [])];
    row.realInAnswer = pii.filter((v) => answer.includes(v)).length;
    await page.screenshot({ path: `${out}/bar-${d.id}-2-answer.png` });
    writeFileSync(resolve(out, `bar-${d.id}-answer.txt`), answer);
    row.unresolvedContext = row.unresolved.map((ph) => { const i = answer.indexOf(ph); return answer.slice(Math.max(0, i - 80), i + ph.length + 40).replace(/\s+/g, ' '); });
    rows.push(row);
    console.log(JSON.stringify(row));
  }
  console.log('\n| Document | Format | POPIA values | Bar summary | Result | Time | Leaked (requests / chat page) | Placeholders in message | Real values shown in answer | Unresolved |');
  console.log('|---|---|---|---|---|---|---|---|---|---|');
  for (const r of rows) console.log(`| ${r.id} | ${r.format} | ${r.pii} | ${r.summary} | ${r.result} | ${r.seconds}s | ${r.leaksOut.length} / ${r.leaksChat.length} | ${r.placeholders} | ${r.realInAnswer} | ${r.unresolved.length} |`);
  writeFileSync(resolve(out, 'bar-results.json'), JSON.stringify(rows, null, 1));
  if (!process.argv.includes('--keep-open')) await ctx.close();
  return rows.some((r) => r.result !== 'answered' || r.leaksChat.length || r.unresolved.length) ? 1 : 0;
}

/** A Word file as the AI would return it: every placeholder of the sent message, some split over two runs. */
async function aiDocx(placeholders) {
  const run = (t) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
  const paras = placeholders.map((p, i) => `<w:p>${run('Item ' + (i + 1) + ': ')}${i % 2 ? run(p.slice(0, 4)) + run(p.slice(4)) : run(p)}</w:p>`);
  const z = new JSZip();
  z.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  z.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paras.join('')}</w:body></w:document>`);
  return z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

const rows = [];
for (const d of docs) {
  const file = resolve(data, d.file);
  const pii = mustMask([...d.gold, ...d.task.gold]);
  const row = { id: d.id, format: d.format, pii: pii.length, result: '', seconds: 0, leaksOut: [], leaksChat: [], placeholders: 0, unresolved: [], restoredFile: '' };
  outgoing.length = 0;
  await ws.click('#new-chat');
  await ws.fill('#prompt', d.task.text);
  await ws.setInputFiles('#files', file);
  const t0 = Date.now();
  await ws.click('#send');
  row.result = await ws
    .waitForFunction(
      () => {
        const t = [...document.querySelectorAll('.turn')].at(-1);
        if (!t) return null;
        if (t.querySelector('.ai-actions')) return 'answered';
        if (t.querySelector('.status.error') && !t.querySelector('.review')) return 'error';
        if (t.querySelector('.review')) return 'held back';
        return null;
      },
      null,
      { timeout: 600_000, polling: 1000 },
    )
    .then((h) => h.jsonValue());
  row.seconds = Math.round((Date.now() - t0) / 1000);
  // "held back" = the leak guard wants a look first; send anyway, as a user would after checking.
  if (row.result === 'held back') {
    row.guard = await ws.$$eval('.turn .review li, .turn .review .risk', (els) => els.map((e) => e.textContent.trim()).slice(0, 8));
    const sendAnyway = ws.locator('.turn .review button').filter({ hasText: /send/i }).first();
    if (await sendAnyway.count()) {
      await sendAnyway.click();
      row.result = await ws
        .waitForFunction(() => ([...document.querySelectorAll('.turn')].at(-1)?.querySelector('.ai-actions') ? 'answered' : null), null, { timeout: 600_000, polling: 1000 })
        .then((h) => h.jsonValue())
        .catch(() => 'held back');
    }
  }
  await ws.screenshot({ path: `${out}/${d.id}-workspace.png`, fullPage: true });

  const sent = outgoing.join('\n');
  row.leaksOut = pii.filter((v) => sent.includes(v));
  const chat = ctx.pages().find((p) => p.url().includes('claude.ai'));
  if (chat) {
    const msg = await chat.$$eval('[data-testid="user-message"]', (els) => els.at(-1)?.innerText ?? '');
    row.leaksChat = pii.filter((v) => msg.includes(v));
    row.placeholders = new Set(msg.match(PH) ?? []).size;
    await chat.screenshot({ path: `${out}/${d.id}-claude.png` });
  }
  const answer = await ws.$$eval('.turn .msg.ai .text', (els) => els.at(-1)?.innerText ?? '');
  row.unresolved = [...new Set(answer.match(PH) ?? [])];
  row.answerRealValues = pii.filter((v) => answer.includes(v)).length;

  // An Office file from the AI: the placeholders of this conversation (from the attached document's clean text).
  const job = await ws.evaluate(() => chrome.storage.session.get(null)).catch(() => ({}));
  const allPh = [...new Set(JSON.stringify(job).match(PH) ?? [])].slice(0, 40);
  if (allPh.length) {
    const inFile = resolve(out, `${d.id}-ai-reply.docx`);
    writeFileSync(inFile, await aiDocx(allPh));
    const dl = ws.waitForEvent('download', { timeout: 20_000 }).catch(() => null);
    await ws.setInputFiles('#restore-files', inFile);
    const download = await dl;
    if (download) {
      const target = resolve(out, `${d.id}-restored.docx`);
      await download.saveAs(target);
      const xml = await (await JSZip.loadAsync(readFileSync(target))).file('word/document.xml').async('string');
      const left = xml.replace(/<[^>]+>/g, '').match(PH) ?? [];
      row.restoredFile = `${allPh.length - left.length}/${allPh.length} placeholders filled`;
    } else row.restoredFile = 'no download';
  } else row.restoredFile = 'no placeholders found';

  rows.push(row);
  console.log(JSON.stringify(row));
}

console.log('\n| Document | Format | POPIA values | Result | Time | Leaked (requests / chat page) | Placeholders sent | Unresolved in answer | AI file restored |');
console.log('|---|---|---|---|---|---|---|---|---|');
for (const r of rows)
  console.log(`| ${r.id} | ${r.format} | ${r.pii} | ${r.result} | ${r.seconds}s | ${r.leaksOut.length} / ${r.leaksChat.length} | ${r.placeholders} | ${r.unresolved.length} | ${r.restoredFile} |`);
writeFileSync(resolve(out, 'results.json'), JSON.stringify(rows, null, 1));
const failed = rows.filter((r) => r.result !== 'answered' || r.leaksOut.length || r.leaksChat.length || r.unresolved.length).length;
console.log(failed ? `\nFAILED: ${failed}/${rows.length}` : `\nOK: ${rows.length}/${rows.length}`, '→', out);
if (!process.argv.includes('--keep-open')) await ctx.close();
process.exit(failed ? 1 : 0);
