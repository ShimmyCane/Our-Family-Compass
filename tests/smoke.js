// Browser tests: `node tests/smoke.js`. Needs playwright installed globally (NODE_PATH=$(npm root -g)).
// All network is blocked; the family database is a stand-in inside the page. Every word typed here is made up.
const path = require('path');
const { chromium } = require('playwright');
const ROOT = process.env.APP_ROOT || path.join(__dirname, '..');
const URL_ = 'file://' + path.join(ROOT, 'index.html');

// stand-in for fetch, the microphone and the recorder; `window.db` steers and records it
const STAND_IN = () => {
  const db = window.db = { rows: [], calls: [], uploads: [], uploadFails: false, linkAllowed: true, refreshStatus: 200, expired: false, max: 1000 };
  window.fetch = async (url, o = {}) => {
    const u = new URL(url), method = o.method || 'GET', p = u.pathname;
    db.calls.push(method + ' ' + p + u.search);
    const reply = (status, body) => new Response(body === undefined ? '' : JSON.stringify(body), { status });
    if (p === '/auth/v1/token') {
      if (db.refreshStatus !== 200) return reply(db.refreshStatus, { msg: 'no' });
      db.expired = false;
      return reply(200, { access_token: 'a2', refresh_token: 'r2', expires_in: 3600 });
    }
    if (db.expired) return reply(401, { message: 'JWT expired' });
    if (p.startsWith('/storage/')) {
      if (db.uploadFails) return reply(500, { message: 'upload failed' });
      db.uploads.push(p.split('ofc-voice/')[1]); return reply(200, {});
    }
    if (p === '/rest/v1/ofc_thoughts') {
      if (method === 'GET') {
        const from = +u.searchParams.get('offset') || 0, n = Math.min(+u.searchParams.get('limit') || db.max, db.max);
        return reply(200, db.rows.slice(from, from + n));
      }
      if (method === 'PATCH') {
        const row = db.rows.find((r) => 'eq.' + r.id === u.searchParams.get('id') && !r.voice_path);
        if (!row || !db.linkAllowed) return reply(200, []);
        row.voice_path = JSON.parse(o.body).voice_path; return reply(200, [row]);
      }
      JSON.parse(o.body).forEach((r) => { if (!db.rows.some((x) => x.id === r.id)) db.rows.push(r); });
      return reply(201);
    }
    return reply(200, []);
  };
  navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [{ stop() {} }] });
  window.MediaRecorder = class {
    static isTypeSupported(t) { return t === 'audio/webm'; }
    constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm'; }
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; setTimeout(() => { this.ondataavailable({ data: new Blob(['sound'], { type: 'audio/webm' }) }); this.onstop(); }, 20); }
  };
};
const SIGNED_IN = () => { if (!localStorage.getItem('ofc.session')) localStorage.setItem('ofc.session', JSON.stringify({ access_token: 'a1', refresh_token: 'r1', expires_at: Date.now() + 1000, email: 'test@example.com' })); };

let browser, failed = 0;
async function page(opts = {}) {
  const ctx = opts.ctx || await browser.newContext({ viewport: opts.viewport || { width: 1180, height: 800 } });
  await ctx.route(/^https?:/, (r) => r.abort());
  const p = await ctx.newPage();
  p.errors = [];
  p.on('pageerror', (e) => p.errors.push(e.message));
  p.on('dialog', (d) => d.accept());
  await p.addInitScript(STAND_IN);
  for (const s of opts.init || []) await p.addInitScript(s);
  await p.goto(URL_);
  return p;
}
function check(ok, what) { if (!ok) throw new Error(what); }
async function test(name, fn) {
  try { await fn(); console.log('ok   ' + name); }
  catch (e) { failed++; console.log('FAIL ' + name + ': ' + e.message.split('\n')[0]); }
}
const write = async (p, room, text) => { await p.evaluate((r) => OFCApp.open(r), room); await p.fill('#thoughtText', text); await p.click('#thoughtSave'); };
const wait = (p, fn, arg) => p.waitForFunction(fn, arg, { timeout: 3000 });
const text = (p, sel) => p.textContent(sel);
const record = async (p) => {   // turn voice notes on, walk into a room, start recording
  await p.click('#gear'); await p.click('.seg[data-key=voice] button[data-v="1"]'); await p.click('#closeDrawer');
  await p.evaluate(() => OFCApp.open('gate')); await p.click('#voiceRec');
  await wait(p, () => /Stop/.test(document.getElementById('voiceRec').textContent));
};

(async () => {
  browser = await chromium.launch();

  for (const width of [375, 768, 1180]) {
    await test('layout and basics at ' + width + ' px', async () => {
      const p = await page({ viewport: { width, height: 800 } });
      const wide = () => p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      check(await wide() <= 0, 'page scrolls sideways');
      await write(p, 'gate', 'a made-up thought ' + 'x'.repeat(200));
      check((await text(p, '#roomThoughts')).includes('a made-up thought'), 'thought not listed');
      check(await p.evaluate(() => { const b = document.querySelector('#sheet .sheetBody'); return b.scrollWidth <= b.clientWidth; }), 'sheet scrolls sideways');
      await p.click('#sheetClose'); await p.click('#gear');
      check(await wide() <= 0, 'drawer scrolls sideways');
      check(!p.errors.length && !(await p.evaluate(() => OFCApp.info().errors.length)), 'errors: ' + p.errors);
      await p.context().close();
    });
  }

  await test('a full device says so next to the button', async () => {
    const p = await page();
    await p.evaluate(() => { Storage.prototype.setItem = () => { throw new Error('QuotaExceededError'); }; });
    await write(p, 'gate', 'kept nowhere');
    check(/NOT saved/.test(await text(p, '#saveSaid')), 'no warning in the sheet');
    check(/not saving/.test(await text(p, '#statusPill')), 'pill not changed');
    await p.context().close();
  });

  await test('a second open tab does not overwrite the first', async () => {
    const a = await page(), b = await page({ ctx: a.context() });
    await write(a, 'gate', 'from tab one'); await write(b, 'gate', 'from tab two');
    const n = await a.evaluate(() => JSON.parse(localStorage.getItem('ofc.thoughts')).length);
    check(n === 2, n + ' thoughts kept, wanted 2');
    await a.context().close();
  });

  await test('unreadable stored writing is set aside, not written over', async () => {
    const p = await page();
    await p.evaluate(() => localStorage.setItem('ofc.thoughts', '[{"cut off'));
    await p.reload(); await write(p, 'gate', 'new one');
    const kept = await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('ofc.thoughts.unreadable')).map((k) => localStorage.getItem(k)));
    check(kept[0] === '[{"cut off', 'old text is gone');
    await p.context().close();
  });

  await test('Keep while recording keeps the recording with that thought', async () => {
    const p = await page(); await record(p);
    await p.fill('#thoughtText', 'spoken too'); await p.click('#thoughtSave');
    await wait(p, () => OFCApp.thoughts().length === 1);
    check(await p.evaluate(() => OFCApp.thoughts()[0].voice === true), 'saved without its recording');
    await p.context().close();
  });

  await test('a dropped recording does not move to the next room', async () => {
    const p = await page(); await record(p);
    await p.click('#sheetClose'); await p.evaluate(() => OFCApp.open('library'));
    await p.waitForTimeout(100);
    check(await p.evaluate(() => document.getElementById('voicePreview').hidden), 'old recording is attached here');
    await p.context().close();
  });

  await test('a failing recording store is reported and the clip is still sent', async () => {
    const p = await page({ init: [SIGNED_IN] }); await record(p);
    await p.evaluate(() => { IDBObjectStore.prototype.put = function () { this.transaction.abort(); }; });
    await p.click('#voiceRec'); await p.waitForTimeout(60);
    await p.fill('#thoughtText', 'clip cannot be kept'); await p.click('#thoughtSave');
    await wait(p, () => db.uploads.length === 1 && db.rows.length === 1);
    check(/could not keep/.test(await text(p, '#saveSaid')), 'no warning in the sheet');
    await p.context().close();
  });

  for (const status of [500, 429]) {
    await test('a token renewal answered ' + status + ' keeps the sign-in', async () => {
      const p = await page({ init: [SIGNED_IN] });
      await p.evaluate(async (s) => { db.expired = true; db.refreshStatus = s; await Family.sync().catch(() => {}); }, status);
      check(await p.evaluate(() => Family.signedIn()), 'signed out');
      await p.context().close();
    });
  }
  await test('a rejected refresh token signs out', async () => {
    const p = await page({ init: [SIGNED_IN] });
    await p.evaluate(async () => { db.expired = true; db.refreshStatus = 400; await Family.sync().catch(() => {}); });
    check(!(await p.evaluate(() => Family.signedIn())), 'still signed in');
    await p.context().close();
  });

  await test('pulls every row past 1000 and does not send them back', async () => {
    const p = await page({ init: [SIGNED_IN] });
    const out = await p.evaluate(async () => {
      for (let i = 0; i < 2300; i++) db.rows.push({ id: 't-' + i, room: 'gate', author: '', about: '', text: 'made up ' + i, thought_at: '2026-12-01T00:00:00Z' });
      await Family.sync(); db.calls = []; await Family.sync();
      return { n: OFCApp.thoughts().length, posts: db.calls.filter((c) => c.startsWith('POST /rest/v1/ofc_thoughts')).length };
    });
    check(out.n === 2300, 'got ' + out.n); check(out.posts === 0, out.posts + ' posts of rows already there');
    await p.context().close();
  });

  await test('words are sent when the recording fails; the recording is linked later', async () => {
    const p = await page({ init: [SIGNED_IN] }); await record(p);
    await p.evaluate(() => { db.uploadFails = true; db.linkAllowed = false; });
    await p.click('#voiceRec'); await p.waitForTimeout(60);
    await p.fill('#thoughtText', 'words first'); await p.click('#thoughtSave');
    await wait(p, () => db.rows.length === 1);
    await p.evaluate(async () => { db.uploadFails = false; await Family.sync(); });   // before 002: sent, not linked
    check(await p.evaluate(() => db.uploads.length === 1 && !db.rows[0].voice_path), 'unexpected before 002');
    check(/not yet linked/.test(await text(p, '#familyStatus')), 'not said');
    await p.evaluate(async () => { db.linkAllowed = true; await Family.sync(); });
    check(await p.evaluate(() => /^main\/t-.*\.webm$/.test(db.rows[0].voice_path)), 'not linked');
    await p.context().close();
  });

  await browser.close();
  console.log(failed ? failed + ' failed' : 'all passed');
  process.exit(failed ? 1 : 0);
})();
