const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
let playwright;
try { playwright = require('playwright'); }
catch { playwright = require('C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1117-1425-0_26.1117.1425.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright'); }
const { chromium } = playwright;
const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'selection-helper.js'), 'utf8');
const fixture = fs.readFileSync(path.join(__dirname, 'fixture.html'), 'utf8');
const server = http.createServer((req, res) => {
  if (process.env.QRA_REFERENCE && req.url.startsWith('/qr-reference/')) {
    const name = req.url.slice('/qr-reference/'.length);
    if (!['whitelist.js', 'api.js', 'constants.js', 'logger.js', 'style.css'].includes(name)) { res.statusCode = 404; return res.end(); }
    res.setHeader('Content-Type', name.endsWith('.css') ? 'text/css' : 'text/javascript');
    return res.end(fs.readFileSync(path.join(process.env.QRA_REFERENCE, name)));
  }
  const name = req.url.split('?')[0].replace('/scripts/extensions/third-party/fixture/', '/');
  if (name === '/') { res.setHeader('Content-Type', 'text/html'); return res.end(fixture); }
  const file = path.join(root, name);
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) { res.statusCode = 404; return res.end(); }
  res.setHeader('Content-Type', 'text/javascript'); res.end(fs.readFileSync(file));
});
(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true, channel: 'msedge' });
  try {
    for (const order of ['script', 'injected', 'extension', 'script-extension', 'extension-script']) {
      const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
      const errors = [];
      page.on('pageerror', e => { errors.push(e.message); console.error(order, e.message); });
      await page.route('https://api.github.com/**', route => route.fulfill({ json: { sha: 'a'.repeat(40) } }));
      await page.route('https://cdn.jsdelivr.net/**', route => route.fulfill({ body: source }));
      await page.route('https://raw.githubusercontent.com/**', route => route.fulfill({ body: source }));
      await page.route('**/scripts/extensions.js', route => route.fulfill({ contentType: 'text/javascript', body: 'export const extensionTypes = { "third-party/fixture": "local" };' }));
      let updateRequests = 0;
      await page.route('**/api/extensions/version', route => {
        assert.deepEqual(route.request().postDataJSON(), { extensionName: '/fixture', global: false });
        return route.fulfill({ json: { isUpToDate: false, currentBranchName: 'installed-branch', remoteUrl: 'https://github.com/m61-oss/tavern-selection-helper.git' } });
      });
      await page.route('**/api/extensions/update', route => {
        updateRequests++;
        if (updateRequests === 1) return route.fulfill({ status: 500, body: 'temporary failure' });
        return route.fulfill({ json: { isUpToDate: false } });
      });
      await page.goto(`http://127.0.0.1:${server.address().port}/`);
      await page.evaluate((nativeOnly) => {
        const original = SillyTavern.getContext;
        const settings = { m61SelectionHelper: { deleteEnabled: true, deleteConfirm: false, replaceEnabled: true,
          editEnabled: true, persistentEye: false,
          groups: [{ id: 'm61-default', name: '保留分组', phrases: [{ id: 'p', text: '保留短语' }] }] } };
        window.persistedSettings = settings;
        window.fixtureChatMetadata = {};
        SillyTavern.getContext = () => ({ ...original(), extensionSettings: settings, chatMetadata: fixtureChatMetadata,
          saveSettingsDebounced: () => {}, saveChat: async () => {
            assertChatMarked(); saves++;
          },
          getRequestHeaders: () => ({ 'X-CSRF-Token': 'fixture-token' }),
          updateMessageBlock: id => render(id),
          eventSource: { ...original().eventSource, emit: async (e, ...args) => window.emit(e, ...args) },
        });
        document.body.insertAdjacentHTML('beforeend', '<div id="extensions_settings2"></div><button id="extensions_details"></button>');
        document.body.insertAdjacentHTML('beforeend', '<form id="send_form"></form>');
        window.appendInexistentScriptButtons = () => {};
        window.getButtonEvent = name => name;
        window.eventOn = (_, fn) => { window.openSettings = fn; return { stop() {} }; };
        if (nativeOnly) delete window.TavernHelper;
      }, order === 'extension');
      for (const kind of order.split('-')) {
        if (kind === 'script') await page.addScriptTag({ content: source });
        else if (kind === 'injected') {
          await page.evaluate(() => { window.delayedHelper = window.TavernHelper; delete window.TavernHelper; });
          await page.addScriptTag({ content: source });
          assert.equal(await page.evaluate(() => __tavernSelectionDeleteV1.status.phase), 'waiting');
          await page.evaluate(() => {
            window.getChatMessages = delayedHelper.getChatMessages;
            window.setChatMessages = delayedHelper.setChatMessages;
          });
        }
        else await page.evaluate(() => import('/scripts/extensions/third-party/fixture/src/extension-entry.mjs'));
      }
      const expected = order.includes('extension') ? 'extension' : 'script';
      await page.waitForFunction(() => window.__tavernSelectionDeleteV1?.status.phase === 'mounted');
      assert.equal(await page.evaluate(() => __tavernSelectionDeleteV1.kind), expected);
      assert.equal(await page.locator('#tsd-toolbar').count(), 1);
      await page.evaluate(() => window.emit('start', 'normal', {}, false));
      await page.evaluate(() => selectText('.mes[mesid="2"] .mes_text', 0, 5));
      await page.waitForFunction(() => !document.querySelector('#tsd-toolbar').hidden);
      assert.equal(await page.locator('#tsd-toolbar').evaluate(el => el.hidden), false, 'an interrupted slash command leaves the toolbar unlocked');
      await page.evaluate(() => window.emit('end'));
      await page.evaluate(() => window.emit('start', 'normal', {}, false));
      await page.evaluate(() => window.emit('after-commands', 'normal', {}, false));
      await page.evaluate(() => selectText('.mes[mesid="2"] .mes_text', 0, 5));
      await page.waitForFunction(() => document.querySelector('#tsd-toolbar').hidden);
      await page.evaluate(() => window.emit('stop'));
      await page.evaluate(() => selectText('.mes[mesid="2"] .mes_text', 0, 5));
      await page.waitForFunction(() => !document.querySelector('#tsd-toolbar').hidden);
      await page.evaluate(() => window.emit('start', 'normal', {}, true));
      await page.evaluate(() => window.emit('after-commands', 'normal', {}, true));
      await page.evaluate(() => selectText('.mes[mesid="2"] .mes_text', 0, 5));
      await page.waitForFunction(() => !document.querySelector('#tsd-toolbar').hidden);
      await page.evaluate(() => window.emit('stop'));
      await page.evaluate(() => {
        const area = document.querySelector('.mes[mesid="1"] .mes_text');
        area.replaceChildren();
        const frame = document.createElement('iframe');
        frame.srcdoc = '<!doctype html><body style="padding-top:60px;min-height:800px"><span style="color:rgb(12, 34, 56);font:23px Georgia,serif">这是一段 加粗文字，以及原始标签</span></body>';
        area.append(frame);
      });
      await page.waitForFunction(() => {
        const frame = document.querySelector('.mes[mesid="1"] iframe');
        return frame?.contentDocument?.getElementById('tsd-mask-style');
      });
      await page.evaluate(() => {
        const frame = document.querySelector('.mes[mesid="1"] iframe');
        const text = frame.contentDocument.querySelector('span').firstChild;
        const range = frame.contentDocument.createRange();
        range.setStart(text, 5); range.setEnd(text, 7);
        const selection = frame.contentWindow.getSelection();
        selection.removeAllRanges(); selection.addRange(range);
        frame.contentDocument.dispatchEvent(new Event('selectionchange'));
      });
      await page.waitForFunction(() => !document.querySelector('#tsd-toolbar').hidden);
      assert.equal(await page.locator('#tsd-delete').isVisible(), true, 'iframe text selection exposes delete');
      await page.locator('#tsd-inline-edit').click();
      await page.waitForFunction(() => !!document.querySelector('iframe').contentDocument.querySelector('.tsd-inline-input'));
      assert.equal(await page.locator('#tsd-inline-save').isVisible(), true, 'iframe editor exposes its save control');
      assert.equal(await page.locator('#tsd-inline-cancel').isVisible(), true, 'iframe editor exposes its cancel control');
      const iframeEditorStyle = await page.evaluate(() => {
        const frame = document.querySelector('.mes[mesid="1"] iframe');
        const expected = getComputedStyle(frame.contentDocument.querySelector('span'));
        const actual = getComputedStyle(frame.contentDocument.querySelector('.tsd-inline-input'));
        return { expectedColor: expected.color, actualColor: actual.color, expectedFont: expected.fontFamily, actualFont: actual.fontFamily };
      });
      assert.equal(iframeEditorStyle.actualColor, iframeEditorStyle.expectedColor, 'iframe editor preserves selected text color');
      assert.equal(iframeEditorStyle.actualFont, iframeEditorStyle.expectedFont, 'iframe editor preserves selected text font');
      await page.mouse.wheel(0, 140);
      await page.waitForTimeout(100);
      const iframeEditGeometry = await page.evaluate(() => {
        const frame = document.querySelector('.mes[mesid="1"] iframe');
        const input = frame.contentDocument.querySelector('.tsd-inline-input');
        const controls = document.querySelector('#tsd-inline-actions').getBoundingClientRect();
        const point = document.elementFromPoint(controls.left + 15, controls.top + 15);
        return { position: getComputedStyle(input).position, clickable: !!point?.closest('#tsd-inline-actions') };
      });
      assert.equal(iframeEditGeometry.position, 'static', 'iframe editing remains in the original text flow');
      assert.equal(iframeEditGeometry.clickable, true, 'iframe controls are on screen and hit-testable');
      await page.locator('#tsd-inline-cancel').click();
      assert.equal(await page.locator('iframe').evaluate(frame => frame.contentDocument.querySelectorAll('.tsd-inline-input').length), 0, 'cancel removes the editor from the iframe');
      assert.equal(await page.locator('iframe').evaluate(frame => frame.contentDocument.body.textContent), '这是一段 加粗文字，以及原始标签', 'cancel restores original iframe text');
      assert.equal(await page.locator('iframe').evaluate(frame => frame.contentWindow.getSelection().isCollapsed), true, 'cancel clears iframe selection');
      assert.equal(await page.locator('.tsd-inline-input').count(), 0, 'cancel removes the iframe edit input');
      assert.equal(await page.locator('#tsd-edit-origin').count(), 0, 'cancel removes the iframe edit anchor');
      assert.equal(await page.locator('#tsd-inline-actions').count(), 0, 'cancel removes iframe edit actions');
      assert.equal(await page.locator('#tsd-inline-frame').count(), 0, 'cancel removes the iframe edit outline');
      await page.evaluate(() => {
        const owner = document.querySelector('iframe').contentDocument;
        const text = [...owner.querySelector('span').childNodes].find(node => node.textContent === '加粗');
        const range = owner.createRange(); range.selectNodeContents(text);
        owner.getSelection().removeAllRanges(); owner.getSelection().addRange(range);
        owner.dispatchEvent(new Event('selectionchange'));
      });
      await page.waitForFunction(() => !document.querySelector('#tsd-toolbar').hidden);
      await page.locator('#tsd-inline-edit').click();
      await page.locator('iframe').evaluate(frame => { frame.contentDocument.querySelector('.tsd-inline-input').textContent = '修改'; });
      await page.locator('#tsd-inline-save').click();
      await page.waitForFunction(() => messages[1].mes.includes('**修改文字**'));
      assert.equal(await page.evaluate(() => [...document.querySelectorAll('iframe')].some(frame => frame.contentDocument.querySelector('.tsd-inline-input'))), false, 'save removes the iframe editor');
      if (expected === 'extension') {
        assert.equal(await page.evaluate(() => window.qrAssistantExtensionApi?.filter(row => row.dom_id === 'm61-selection-helper-qr').length), 1);
        assert.equal(await page.locator('#extensions_settings2 #m61-selection-helper-settings').count(), 0);
        assert.equal(await page.locator('#send_form #qr--bar .qr--button#m61-selection-helper-settings').count(), 1);
        assert.equal(await page.locator('#m61-selection-helper-settings').evaluate(el => el.tagName), 'DIV');
        assert.equal(await page.locator('#m61-selection-helper-qr').evaluate(el => el.classList.contains('gap-[5px]')), true);
        await page.evaluate(() => document.querySelector('#qr--bar').remove());
        await page.waitForFunction(() => !!document.querySelector('#send_form #qr--bar #m61-selection-helper-settings'));
        await page.evaluate(() => {
          persistedSettings.quickReplyV2 = { isCombined: true };
          const bar = document.createElement('div'); bar.id = 'qr--bar';
          bar.innerHTML = '<div class="qr--buttons" data-fixture="combined"><button>其他快捷回复</button></div>';
          document.getElementById('send_form').prepend(bar);
        });
        await page.waitForFunction(() => !!document.querySelector('[data-fixture="combined"] #m61-selection-helper-settings'));
        assert.equal(await page.locator('[data-fixture="combined"] > #m61-selection-helper-qr > #m61-selection-helper-settings').count(), 1);
        assert.equal(await page.locator('#m61-selection-helper-settings').count(), 1);
        assert.equal(await page.locator('[data-fixture="combined"]').textContent(), '其他快捷回复选中文字助手设置');
        if (process.env.QRA_REFERENCE) {
          await page.addStyleTag({ url: '/qr-reference/style.css' });
          await page.evaluate(async () => {
            const { applyWhitelistDOMChanges, observeBarMutations } = await import('/qr-reference/whitelist.js');
            window.applyQrWhitelist = applyWhitelistDOMChanges;
            persistedSettings['qr-assistant'] = { enabled: true, whitelist: [] };
            const bar = document.querySelector('[data-fixture="combined"]');
            const other = document.createElement('div');
            other.id = 'script_container_other'; other.className = 'qr--buttons'; other.textContent = '其他脚本';
            bar.append(other);
            applyWhitelistDOMChanges(); observeBarMutations();
          });
          assert.equal(await page.locator('#m61-selection-helper-settings').isVisible(), false);
          assert.equal(await page.locator('#script_container_other').isVisible(), false);
          await page.evaluate(async () => {
            const { fetchQuickReplies, triggerRawDom } = await import('/qr-reference/api.js');
            if (!fetchQuickReplies().scripts.some(row => row.domId === 'm61-selection-helper-qr')) throw new Error('entry missing from QR menu');
            triggerRawDom('m61-selection-helper-qr');
          });
          assert.equal(await page.locator('#tsd-panel').evaluate(el => el.hidden), false);
          await page.locator('#tsd-panel-close').click();
          await page.evaluate(() => {
            persistedSettings['qr-assistant'].whitelist = ['m61-selection-helper-qr'];
            applyQrWhitelist();
          });
          assert.equal(await page.locator('#m61-selection-helper-settings').isVisible(), true);
          assert.equal(await page.locator('#script_container_other').isVisible(), false);
          await page.evaluate(() => {
            persistedSettings['qr-assistant'].enabled = false; applyQrWhitelist();
          });
        }
        await page.evaluate(() => {
          persistedSettings.quickReplyV2.isCombined = false;
          document.querySelector('[data-fixture="combined"]').append(document.createElement('span'));
        });
        await page.waitForFunction(() => !!document.querySelector('#qr--bar > #m61-selection-helper-qr > #m61-selection-helper-settings'));
      }
      await page.evaluate(() => {
        const theme = document.createElement('style');
        theme.textContent = '#tsd-panel-dialog { background: transparent !important; }';
        document.head.append(theme);
      });
      if (expected === 'extension') await page.locator('#m61-selection-helper-settings').click();
      else await page.evaluate(() => openSettings());
      assert.ok((await page.locator('#tsd-panel-dialog').textContent()).includes('保留分组'));
      assert.ok((await page.locator('#tsd-panel-dialog').textContent()).includes('保留短语'));
      const dialogColor = await page.locator('#tsd-panel-dialog').evaluate(el => {
        const color = getComputedStyle(el).backgroundColor;
        const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
        ctx.fillStyle = color;
        const probe = document.createElement('div');
        probe.style.backgroundColor = ctx.fillStyle;
        document.body.append(probe);
        const normalized = getComputedStyle(probe).backgroundColor;
        probe.remove();
        const match = normalized.match(/rgba?\(([^)]+)\)/);
        if (match) return match[1].split(',').map(value => Number(value.trim()));
        const srgb = normalized.match(/color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)(?:\s*\/\s*([\d.]+))?\)/);
        return srgb ? [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255, Number(srgb[4] ?? 1)] : normalized;
      });
      assert.equal(dialogColor.length, 4, 'settings dialog color has an alpha channel');
      assert.ok(dialogColor.slice(0, 3).every(value => Math.abs(value - 36) < .01), 'settings dialog keeps the Tavern theme RGB');
      assert.equal(dialogColor[3], 1, 'settings dialog stays opaque despite a beauty override');
      if (expected === 'extension') {
        await page.locator('#tsd-panel-version').click();
        await page.waitForFunction(() => !document.getElementById('tsd-update-install').disabled);
        await page.locator('#tsd-update-install').click();
        await page.waitForFunction(() => document.getElementById('tsd-update-status').textContent.includes('可以重试'));
        assert.equal(await page.locator('#tsd-update-install').isDisabled(), false);
        await page.locator('#tsd-update-install').click();
        await page.waitForFunction(() => document.getElementById('tsd-update-status').textContent.includes('更新完成'));
        assert.equal(updateRequests, 2);
        assert.equal(await page.locator('#tsd-panel').evaluate(el => el.hidden), false);
        assert.equal(await page.locator('#tsd-update-install').isDisabled(), true);
        assert.equal(await page.locator('#tsd-update-check').isDisabled(), true);
      }
      await page.locator('#tsd-panel-close').click();
      await page.evaluate(() => {
        window.assertChatMarked = () => {
          if (fixtureChatMetadata.tainted !== true) throw new Error('chat must be marked before saving');
        };
        const saveMessages = window.TavernHelper?.setChatMessages || window.setChatMessages;
        const guardedSave = async (...args) => { assertChatMarked(); return saveMessages(...args); };
        if (window.TavernHelper) window.TavernHelper.setChatMessages = guardedSave;
        if (window.setChatMessages) window.setChatMessages = guardedSave;
      });
      await page.locator('.mes[mesid="2"] .mes_text').scrollIntoViewIfNeeded();
      await page.evaluate(() => selectText('.mes[mesid="2"] .mes_text', 0, 5));
      await page.waitForFunction(() => !document.querySelector('#tsd-toolbar').hidden);
      await page.locator('#tsd-delete').click();
      if (await page.locator('#tsd-accept').isVisible()) await page.locator('#tsd-accept').click();
      await page.waitForFunction(() => messages[2].mes === ' beta gamma');
      assert.equal(await page.evaluate(() => fixtureChatMetadata.tainted), true, 'message edits must mark the chat before saving');
      assert.equal(await page.locator('.mes[mesid="2"] .mes_text').textContent(), ' beta gamma');
      assert.deepEqual(errors, []);
      await page.evaluate(() => __tavernSelectionDeleteV1());
      assert.equal(await page.locator('#tsd-toolbar').count(), 0);
      assert.equal(await page.locator('#m61-selection-helper-settings').count(), 0);
      if (expected === 'extension') assert.equal(await page.evaluate(() => qrAssistantExtensionApi.length), 0);
      await page.close();
      console.log(`PASS ${order}: shared settings, single instance, deletion/save, cleanup${expected === 'extension' ? ', in-panel native update' : ''}`);
    }
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => server.close());
