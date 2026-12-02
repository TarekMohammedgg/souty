// Offline check for "a provider removed a model": run with `node scripts/check-model-fallback.js`.
// Loads main.js with a stubbed electron and a fake fetch where the first model is gone.
const assert = require('assert');
const Module = require('module');
const os = require('os'), fs = require('fs'), path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'souty-check-'));
const handlers = {}, notices = [];
const stub = () => new Proxy(function () {}, { get: (t, k) => k === 'then' ? undefined : stub(), apply: () => stub() });
const electron = new Proxy({}, {
  get: (t, k) => ({
    app: new Proxy({}, { get: (_, f) => f === 'getPath' ? () => tmp : f === 'isPackaged' ? false : f === 'whenReady' ? () => new Promise(() => {}) : f === 'requestSingleInstanceLock' ? () => true : stub() }),
    ipcMain: { handle: (n, fn) => { handlers[n] = fn; }, on: () => {} },
    safeStorage: { isEncryptionAvailable: () => false },
    Notification: Object.assign(function (o) { return { show: () => notices.push(o.body) }; }, { isSupported: () => true })
  }[k] || stub())
});
const load = Module._load;
Module._load = (req, ...rest) => req === 'electron' ? electron : load(req, ...rest);

const GONE = 'google/gemini-3.1-flash-lite';
const calls = [];
global.fetch = async (url, opts) => {
  const body = JSON.parse(opts.body);
  calls.push(body.model);
  if (body.model === GONE) return { ok: false, status: 404, json: async () => ({ error: { message: `${GONE} is no longer available on OpenRouter` } }) };
  if (url.includes('audio/transcriptions')) return { ok: true, status: 200, json: async () => ({ text: 'hello world' }) };
  return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'hello world' } }] }) };
};

fs.writeFileSync(path.join(tmp, 'settings.json'), JSON.stringify({ apiKey: 'sk-or-test', model: GONE }));
require('../main.js');

(async () => {
  const res = await handlers['transcribe-audio']({}, { base64Audio: 'A'.repeat(600), format: 'wav' });
  assert.strictEqual(res.success, true, res.error);
  assert.strictEqual(res.text, 'hello world');
  assert.strictEqual(res.model, 'microsoft/mai-transcribe-2', 'fell back to the next model');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(tmp, 'settings.json'))).model, 'microsoft/mai-transcribe-2', 'saved model switched');
  assert.strictEqual(notices.length, 1, 'user told once');

  // Translation with every text model gone: a clear "update Souty" error, never an STT model used for text
  calls.length = 0;
  fs.writeFileSync(path.join(tmp, 'settings.json'), JSON.stringify({ apiKey: 'sk-or-test', model: GONE, mode: 'translate' }));
  const res2 = await handlers['transcribe-audio']({}, { base64Audio: 'A'.repeat(600), format: 'wav' });
  assert.strictEqual(res2.success, false);
  assert.match(res2.error, /نزّل أحدث إصدار/);
  assert.ok(!calls.slice(1).includes('microsoft/mai-transcribe-2'), 'translation never sent to the STT model');
  console.log('model fallback: ok');
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
