import assert from 'node:assert/strict';
import test from 'node:test';
import { createExtensionUpdater } from '../src/extension-updater.mjs';

function setup(scope = 'local') {
  const calls = [];
  let fail = false;
  const updater = createExtensionUpdater({
    moduleUrl: 'https://host/scripts/extensions/third-party/renamed/src/extension-entry.mjs',
    getExtensionTypes: async () => ({ 'third-party/renamed': scope }),
    getHeaders: () => ({ 'X-CSRF-Token': 'token' }),
    fetch: async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith('/version')) return { ok: true, json: async () => ({ isUpToDate: false, currentBranchName: 'feature/test', remoteUrl: 'https://github.com/m61-oss/tavern-selection-helper.git' }) };
      if (url.endsWith('/update')) return { ok: !fail, status: 500, json: async () => ({ isUpToDate: false }) };
      return { ok: true, text: async () => '/* 选中文字助手 v9.0.0 | by M61 */\n/* RELEASE_NOTES_START */\nconst releases = [["v9.0.0", ["新版公告"]]];\n/* RELEASE_NOTES_END */' };
    },
  });
  return { updater, calls, setFail(value) { fail = value; } };
}

for (const scope of ['local', 'global']) test(`checks installed ${scope} folder and actual branch, shares requests`, async () => {
  const { updater, calls } = setup(scope);
  await Promise.all([updater.check(), updater.check()]);
  await updater.check();
  assert.equal(calls.filter(row => row.url.endsWith('/version')).length, 1);
  assert.deepEqual(JSON.parse(calls[0].options.body), { extensionName: '/renamed', global: scope === 'global' });
  assert.equal(calls[0].options.headers['X-CSRF-Token'], 'token');
  assert.ok(calls.some(row => row.url.includes('/feature%2Ftest/selection-helper.js')));
  assert.equal(updater.state.version, '9.0.0');
  assert.equal(updater.state.available, true);
});

test('failed update can retry; concurrent updates only install once and require refresh', async () => {
  const { updater, calls, setFail } = setup();
  await updater.check();
  setFail(true);
  await assert.rejects(updater.update(), /更新失败/);
  assert.equal(updater.state.available, true);
  setFail(false);
  await Promise.all([updater.update(), updater.update()]);
  assert.equal(calls.filter(row => row.url.endsWith('/update')).length, 2);
  assert.equal(updater.state.updated, true);
  assert.equal(updater.state.available, false);
  const count = calls.length;
  await updater.check(true);
  await updater.update();
  assert.equal(calls.length, count);
});

test('unknown installation scope refuses to update', async () => {
  const { updater, calls } = setup('unknown');
  await assert.rejects(updater.check(), /安装范围/);
  assert.equal(calls.length, 0);
});

test('optional notes failure does not block native update; malformed host response is rejected', async () => {
  let malformed = true;
  const updater = createExtensionUpdater({
    moduleUrl: 'https://host/scripts/extensions/third-party/folder/src/extension-entry.mjs',
    getExtensionTypes: async () => ({ 'third-party/folder': 'global' }),
    getHeaders: () => ({}),
    fetch: async url => {
      if (!url.startsWith('/api/')) throw new Error('offline');
      return { ok: true, json: async () => malformed ? {} : { isUpToDate: false, currentBranchName: 'dev', remoteUrl: 'https://github.com/m61-oss/tavern-selection-helper.git' } };
    },
  });
  await assert.rejects(updater.check(), /无法识别的更新结果/);
  assert.equal(updater.state.busy, false);
  malformed = false;
  await updater.check(true);
  assert.equal(updater.state.available, true);
  assert.equal(updater.state.source, '');
  await updater.update();
  assert.equal(updater.state.updated, true);
});

test('up to date installation never sends an update request', async () => {
  const calls = [];
  const updater = createExtensionUpdater({
    moduleUrl: 'https://host/scripts/extensions/third-party/folder/src/extension-entry.mjs',
    getExtensionTypes: async () => ({ 'third-party/folder': 'local' }),
    getHeaders: () => ({}),
    fetch: async url => { calls.push(url); return { ok: true, json: async () => ({ isUpToDate: true }) }; },
  });
  await updater.check();
  await updater.update();
  assert.equal(updater.state.available, false);
  assert.deepEqual(calls, ['/api/extensions/version']);
});
