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
const remoteSource = source.replace(/^(\/\* 选中文字助手 v)[\w.+-]+/, (_, prefix) => `${prefix}9.0.0`)
  .replace(/(const releases = \[\s*\["v)[\w.+-]+/, (_, prefix) => `${prefix}9.0.0`);
const fixture = fs.readFileSync(path.join(__dirname, 'fixture.html'), 'utf8');
const server = http.createServer((req, res) => {
  if (process.env.QRA_REFERENCE && req.url.startsWith('/qr-reference/')) {
    const name = req.url.slice('/qr-reference/'.length);
    if (!['whitelist.js', 'api.js', 'constants.js', 'logger.js', 'compat-twintail.js', 'jsr-utils.js', 'style.css'].includes(name)) { res.statusCode = 404; return res.end(); }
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
      await page.route('https://cdn.jsdelivr.net/**', route => route.fulfill({ body: remoteSource }));
      await page.route('https://raw.githubusercontent.com/**', route => route.fulfill({ body: remoteSource }));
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
        const settings = { m61SelectionHelper: { deleteEnabled: true, replaceEnabled: true,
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
        window.buttons = [{ name: '其他按钮', visible: true }, { name: '选中文字助手设置', visible: true }];
        window.updateScriptButtonsWith = fn => window.buttons = fn(window.buttons);
        window.appendInexistentScriptButtons = rows => buttons.push(...rows.filter(row => !buttons.some(b => b.name === row.name)));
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
      await page.evaluate(() => selectText('.mes[mesid="2"] .mes_text', 0, 5));
      await page.waitForFunction(() => !document.querySelector('#tsd-toolbar').hidden);
      await page.evaluate(() => { document.body.dataset.generating = 'true'; });
      await page.waitForFunction(() => document.querySelector('#tsd-toolbar').hidden);
      await page.evaluate(() => { delete document.body.dataset.generating; });
      await page.waitForFunction(() => !document.querySelector('#tsd-toolbar').hidden);
      await page.evaluate(() => { window.emit('afterCommands'); document.body.dataset.generating = 'true'; });
      await page.waitForFunction(() => document.querySelector('#tsd-toolbar').hidden);
      await page.evaluate(() => { delete document.body.dataset.generating; });
      await page.waitForFunction(() => !document.querySelector('#tsd-toolbar').hidden);
      await page.evaluate(() => window.emit('start', 'normal', {}, false));
      await page.evaluate(() => selectText('.mes[mesid="2"] .mes_text', 0, 5));
      await page.waitForFunction(() => !document.querySelector('#tsd-toolbar').hidden);
      assert.equal(await page.locator('#tsd-toolbar').evaluate(el => el.hidden), false, 'an interrupted slash command leaves the toolbar unlocked');
      await page.evaluate(() => window.emit('end'));
      await page.evaluate(() => window.emit('start', 'normal', {}, false));
      await page.evaluate(() => {
        document.body.dataset.generating = 'true';
        window.emit('afterCommands', 'normal', {}, false);
      });
      await page.evaluate(() => selectText('.mes[mesid="2"] .mes_text', 0, 5));
      await page.waitForFunction(() => document.querySelector('#tsd-toolbar').hidden);
      await page.evaluate(() => { delete document.body.dataset.generating; window.emit('stop'); });
      await page.evaluate(() => selectText('.mes[mesid="2"] .mes_text', 0, 5));
      await page.waitForFunction(() => !document.querySelector('#tsd-toolbar').hidden);
      await page.evaluate(() => window.emit('start', 'normal', {}, true));
      await page.evaluate(() => window.emit('afterCommands', 'normal', {}, true));
      await page.evaluate(() => selectText('.mes[mesid="2"] .mes_text', 0, 5));
      await page.waitForFunction(() => !document.querySelector('#tsd-toolbar').hidden);
      await page.evaluate(() => window.emit('stop'));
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
      if (expected === 'extension') await page.locator('#m61-selection-helper-settings').click();
      else await page.evaluate(() => openSettings());
      const qr = page.locator('#tsd-qr-enabled');
      assert.equal(await qr.count(), 1);
      assert.equal(await qr.isChecked(), true);
      await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div id="extensionsMenu"><span>其他入口</span></div>'));
      const wand = page.locator('#m61-selection-helper-wand');
      await wand.waitFor({ state: 'attached' });
      assert.equal(await wand.locator('.fa-text-width').count(), 1);
      await qr.uncheck();
      assert.equal(await page.evaluate(() => persistedSettings.m61SelectionHelper.qrEnabled), false);
      assert.equal(await page.locator('#m61-selection-helper-settings').count(), 0);
      if (expected === 'extension') {
        assert.equal(await page.evaluate(() => qrAssistantExtensionApi.length), 0);
        assert.equal(await page.locator('[data-fixture="combined"] button').count(), 1);
      } else {
        assert.deepEqual(await page.evaluate(() => buttons.filter(b => b.visible).map(b => b.name)), ['其他按钮']);
      }
      await page.click('#tsd-panel-close');
      await page.evaluate(() => document.getElementById('extensionsMenu').outerHTML = '<div id="extensions_menu"></div>');
      await wand.click();
      assert.equal(await page.locator('#extensions_menu').isVisible(), false);
      assert.equal(await qr.isChecked(), false);
      await qr.check();
      if (expected === 'extension') {
        assert.equal(await page.locator('#m61-selection-helper-settings').count(), 1);
        assert.equal(await page.evaluate(() => qrAssistantExtensionApi.length), 1);
      } else {
        assert.deepEqual(await page.evaluate(() => buttons.filter(b => b.visible).map(b => b.name)), ['其他按钮', '选中文字助手设置']);
      }
      assert.ok((await page.locator('#tsd-panel-dialog').textContent()).includes('保留分组'));
      assert.ok((await page.locator('#tsd-panel-dialog').textContent()).includes('保留短语'));
      await page.locator('#tsd-panel-version').click();
      await page.waitForFunction(() => !document.getElementById('tsd-update-install').disabled);
      assert.equal(await page.locator('#tsd-release-notes-list h4').first().textContent(), 'v9.0.0');
      assert.equal(await page.locator('#tsd-release-notes-status').isVisible(), false);
      assert.equal(updateRequests, 0);
      if (expected === 'extension') {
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
      await page.locator('#tsd-accept').click();
      await page.waitForFunction(() => messages[2].mes === ' beta gamma');
      assert.equal(await page.evaluate(() => saves), 1);
      assert.equal(await page.evaluate(() => fixtureChatMetadata.tainted), true, 'message edits must mark the chat before saving');
      assert.equal(await page.locator('.mes[mesid="2"] .mes_text').textContent(), ' beta gamma');
      assert.equal(await page.evaluate(() => localStorage.getItem('m61-selection-helper:history')), null);
      if (order === 'script' || order === 'extension') {
        if (expected === 'extension') await page.locator('#m61-selection-helper-settings').click();
        else await page.evaluate(() => openSettings());
        assert.deepEqual(await page.locator('#tsd-toggles h4').allTextContents(), ['功能开关', '辅助设置']);
        const features = page.locator('#tsd-feature-grid label');
        assert.deepEqual(await features.allTextContents(), ['删除', '替换', '编辑', '首尾选取', '打码', '小眼睛常驻']);
        for (const width of [390, 320]) {
          await page.setViewportSize({ width, height: 568 });
          const cells = await features.evaluateAll(labels => labels.map(label => {
            const { x, y } = label.getBoundingClientRect();
            return { x, y, lines: label.querySelector('.tsd-feature-name span').getClientRects().length,
              fits: label.scrollWidth <= label.clientWidth && label.querySelector('.tsd-feature-name').clientHeight < 30 };
          }));
          for (let i = 0; i < 6; i += 2) {
            assert.equal(cells[i].y, cells[i + 1].y);
            assert.ok(cells[i].x < cells[i + 1].x);
          }
          assert.ok(cells.every(cell => cell.fits && cell.lines === 1), JSON.stringify(cells));
        }
        const confirm = page.locator('#tsd-delete-confirm');
        await confirm.uncheck();
        await page.locator('#tsd-enable-delete').uncheck();
        assert.equal(await confirm.locator('..').isVisible(), false);
        assert.equal(await page.locator('#tsd-ios-selection-avoidance').isVisible(), true);
        await page.locator('#tsd-enable-delete').check();
        assert.equal(await confirm.isVisible(), true);
        assert.equal(await confirm.isChecked(), false);
        await confirm.check();
        const mask = page.locator('#tsd-enable-mask');
        await mask.check();
        const summary = await page.locator('#tsd-mask-summary-value').textContent();
        await mask.uncheck();
        assert.equal(await page.locator('#tsd-mask-appearance').isVisible(), false);
        await mask.check();
        assert.equal(await page.locator('#tsd-mask-appearance').isVisible(), true);
        assert.equal(await page.locator('#tsd-mask-summary-value').textContent(), summary);
        const historyEntry = page.locator('header #tsd-history-entry');
        assert.equal(await historyEntry.locator('.fa-regular.fa-clock').count(), 1);
        assert.equal(await page.locator('#tsd-panel-title-copy').textContent(), '选中文字助手');
        await page.setViewportSize({ width: 320, height: 568 });
        for (const name of ['这是第一个较长的快捷语分组', '这是第二个较长的快捷语分组']) {
          await page.getByRole('button', { name: '添加分组' }).click();
          await page.getByLabel('分组名称').fill(name);
          await page.locator('#tsd-edit-save').click();
        }
        const groupScroll = page.locator('#tsd-group-scroll');
        assert.equal(await groupScroll.evaluate(el => el.scrollWidth > el.clientWidth), true);
        const groupEdit = page.getByRole('button', { name: '重命名分组' });
        const beforeScroll = await groupEdit.boundingBox();
        await groupScroll.evaluate(el => { el.scrollLeft = 0; });
        assert.deepEqual(await groupEdit.boundingBox(), beforeScroll);
        await page.getByRole('button', { name: '添加词条' }).click();
        assert.equal(await historyEntry.isVisible(), false);
        await page.getByLabel('快捷语内容').fill('测试词条');
        await page.locator('#tsd-edit-save').click();
        assert.equal(await page.getByText('测试词条', { exact: true }).isVisible(), true);
        await historyEntry.click();
        assert.equal(await historyEntry.isVisible(), false);
        const history = page.locator('#tsd-history');
        const historyCount = history.locator('#tsd-history-count');
        const manage = page.getByRole('button', { name: '修改记录设置' });
        const limitInput = history.getByRole('spinbutton', { name: '保留上限' });
        const saveLimit = history.getByRole('button', { name: '保存', exact: true });
        assert.equal(await historyCount.textContent(), '0条 · 记录已关闭');
        await manage.click();
        assert.equal(await limitInput.inputValue(), '0');
        await limitInput.fill('100');
        await saveLimit.click();
        await page.locator('#tsd-panel-close').click();
        await page.evaluate(() => { messages[2].mes = 'alpha beta gamma'; render(2); });
        await page.locator('.mes[mesid="2"] .mes_text').scrollIntoViewIfNeeded();
        await page.evaluate(() => selectText('.mes[mesid="2"] .mes_text', 0, 5));
        await page.waitForFunction(() => !document.querySelector('#tsd-toolbar').hidden);
        await page.locator('#tsd-delete').click();
        await page.locator('#tsd-accept').click();
        await page.waitForFunction(() => messages[2].mes === ' beta gamma');
        if (expected === 'extension') await page.locator('#m61-selection-helper-settings').click();
        else await page.evaluate(() => openSettings());
        await historyEntry.click();
        assert.equal(await history.locator('del').textContent(), 'alpha');
        assert.equal(await historyCount.textContent(), '1条 · 保留最近100条记录');
        await history.getByRole('button', { name: '编辑', exact: true }).click();
        assert.equal(await historyCount.textContent(), '0条 · 保留最近100条记录');
        const exportButton = page.getByRole('button', { name: '导出当前页' });
        assert.equal(await exportButton.isDisabled(), true);
        await history.getByRole('button', { name: '删除', exact: true }).click();
        const [download] = await Promise.all([
          page.waitForEvent('download'),
          exportButton.click(),
        ]);
        assert.deepEqual(JSON.parse(fs.readFileSync(await download.path(), 'utf8')), [
          { before: 'alpha beta gamma', after: ' beta gamma' },
        ]);
        assert.equal(await history.locator('del').textContent(), 'alpha');
        const panel = page.locator('#tsd-panel-dialog');
        const clear = page.locator('#tsd-history-clear');
        for (const [width, height] of [[320, 568], [1100, 700]]) {
          await page.setViewportSize({ width, height });
          await page.locator('#tsd-panel-back').click();
          const settingsBounds = await panel.boundingBox();
          const clockBounds = await historyEntry.boundingBox();
          const closeBounds = await page.locator('#tsd-panel-close').boundingBox();
          assert.equal(clockBounds.y, closeBounds.y);
          assert.ok(clockBounds.x < closeBounds.x);
          await page.locator('#tsd-history-entry').click();
          assert.deepEqual(await panel.boundingBox(), settingsBounds);
          const [exportBounds, clearBounds, manageBounds] = await Promise.all([exportButton.boundingBox(), clear.boundingBox(), manage.boundingBox()]);
          assert.equal(clearBounds.y, exportBounds.y);
          assert.equal(clearBounds.y, manageBounds.y);
          assert.ok(exportBounds.x < clearBounds.x && clearBounds.x < manageBounds.x);
          assert.equal(await page.locator('#tsd-history-filters').evaluate(el => el.scrollWidth <= el.clientWidth), true);
          assert.deepEqual(await history.getByRole('group', { name: '操作类型' }).getByRole('button').evaluateAll(buttons =>
            buttons.map(button => [button.getBoundingClientRect().height, getComputedStyle(button).fontSize])),
          Array(4).fill([28, '13px']));
          await manage.click();
          assert.deepEqual(await panel.boundingBox(), settingsBounds);
          assert.deepEqual(await history.getByRole('group', { name: '对比视图' }).getByRole('button').evaluateAll(buttons =>
            buttons.map(button => [button.getBoundingClientRect().height, getComputedStyle(button).fontSize])),
          Array(2).fill([22, '12px']));
          const [inputBounds, saveBounds] = await Promise.all([limitInput.boundingBox(), saveLimit.boundingBox()]);
          assert.equal(inputBounds.y, saveBounds.y);
          assert.equal(inputBounds.height, 28);
          assert.equal(saveBounds.height, 28);
          assert.equal(await limitInput.evaluate(el => getComputedStyle(el).fontSize), '13px');
          assert.equal(await saveLimit.evaluate(el => getComputedStyle(el).fontSize), '12px');
          await history.getByRole('button', { name: '上下', exact: true }).click();
          assert.equal(await history.locator('.tsd-history-side').count(), 2);
          await history.getByRole('button', { name: '行内', exact: true }).click();
          assert.equal(await history.locator('.tsd-history-side').count(), 0);
          await manage.click();
          assert.deepEqual(await panel.boundingBox(), settingsBounds);
        }
        const whiteInputTheme = await page.addStyleTag({ content: 'body input[type=number]{background:white!important;color:white!important;-webkit-text-fill-color:white!important}' });
        await manage.click();
        assert.equal(await limitInput.inputValue(), '100');
        assert.deepEqual(await limitInput.evaluate(el => {
          const style = getComputedStyle(el);
          return [style.backgroundColor === 'rgb(255, 255, 255)', style.webkitTextFillColor];
        }), [false, 'rgb(232, 232, 232)']);
        await whiteInputTheme.evaluate(el => el.remove());
        await manage.click();
        if (process.env.SELECTION_HISTORY_PREVIEW && order === 'script') {
          await page.evaluate(() => {
            const key = 'm61-selection-helper:history';
            const state = JSON.parse(localStorage.getItem(key));
            state.records.push(
              { kind: 'edit', before: '他沉默了很久，最后还是点了点头。', after: '他沉默了很久，最后还是轻轻颔首。' },
              { kind: 'replace', before: '风停了。海面渐渐平静。', after: '风停了，海面渐渐平静。' },
            );
            localStorage.setItem(key, JSON.stringify(state));
          });
          await page.locator('#tsd-panel-back').click();
          await page.locator('#tsd-history-entry').click();
          for (const [width, height, name] of [[320, 568, 'mobile'], [1100, 700, 'desktop']]) {
            await page.setViewportSize({ width, height });
            if (name === 'desktop') {
              await page.addStyleTag({ content: ':root{--SmartThemeBlurTintColor:#f7f6f2;--SmartThemeBodyColor:#2c2a29;--SmartThemeBorderColor:#d2d0cb}' });
              await history.getByRole('button', { name: '上下', exact: true }).click();
            } else {
              await manage.click();
            }
            await panel.screenshot({ path: path.join(process.env.SELECTION_HISTORY_PREVIEW, `history-143-${name}.png`) });
          }
        }
        if (!(await limitInput.isVisible())) await manage.click();
        await limitInput.fill('0');
        await saveLimit.click();
        assert.match(await historyCount.textContent(), /条 · 记录已关闭$/);
        assert.equal(await exportButton.isEnabled(), true);
        assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('m61-selection-helper:history')).limit), 0);
        await page.evaluate(() => {
          const key = 'm61-selection-helper:history';
          const records = Array.from({ length: 31 }, (_, i) => ({ kind: 'delete', before: `旧内容 ${i}`, after: '' }));
          records.push({ kind: 'edit', before: '旧句子', after: '新句子' });
          localStorage.setItem(key, JSON.stringify({ limit: 0, records }));
        });
        await page.locator('#tsd-panel-back').click();
        await historyEntry.click();
        await history.getByRole('button', { name: '删除', exact: true }).click();
        assert.equal(await history.locator('article').count(), 30);
        const cancelClear = page.waitForEvent('dialog').then(async dialog => {
          const message = dialog.message();
          await dialog.dismiss();
          return message;
        });
        await clear.click();
        assert.equal(await cancelClear, '确定清空删除页的31条记录？');
        assert.match(await historyCount.textContent(), /^31条/);
        const confirmClear = page.waitForEvent('dialog').then(dialog => dialog.accept());
        await clear.click();
        await confirmClear;
        assert.equal(await history.locator('article').count(), 0);
        assert.equal(await clear.isDisabled(), true);
        assert.equal(await exportButton.isDisabled(), true);
        await history.getByRole('button', { name: '全部', exact: true }).click();
        assert.equal(await history.locator('article').count(), 1);
        assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('m61-selection-helper:history'))), {
          limit: 0, records: [{ kind: 'edit', before: '旧句子', after: '新句子' }],
        });
        const confirmAll = page.waitForEvent('dialog').then(async dialog => {
          const message = dialog.message();
          await dialog.accept();
          return message;
        });
        await clear.click();
        assert.equal(await confirmAll, '确定清空全部页的1条记录？');
        assert.equal(await history.locator('article').count(), 0);
        const prefix = '他差点连步子都迈不动';
        const suffix = '\n\n湿漉漉的头发。';
        const changes = [['', '。'], ['。', ''], ['。', '！']];
        await page.evaluate(records => {
          localStorage.setItem('m61-selection-helper:history', JSON.stringify({ limit: 0, records }));
        }, changes.map(([removed, added]) => ({ kind: 'edit', before: prefix + removed + suffix, after: prefix + added + suffix })).reverse());
        await page.locator('#tsd-panel-back').click();
        await historyEntry.click();
        await manage.click();
        await history.getByRole('button', { name: '行内', exact: true }).click();
        const diffRows = history.locator('article');
        assert.deepEqual(await diffRows.evaluateAll(rows => rows.map(row =>
          Array.from(row.childNodes).slice(1).map(node => [node.nodeName, node.textContent]))),
        changes.map(([removed, added]) => [
          ['#text', prefix], ...(removed ? [['DEL', removed]] : []), ...(added ? [['INS', added]] : []), ['#text', suffix],
        ]));
        await history.getByRole('button', { name: '上下', exact: true }).click();
        assert.deepEqual(await diffRows.first().locator('.tsd-history-text').allTextContents(), [prefix + suffix, `${prefix}。${suffix}`]);
        assert.deepEqual(await diffRows.first().locator('.tsd-history-side').evaluateAll(sides =>
          sides.map(side => getComputedStyle(side).borderTopWidth)), ['0px', '1px']);
      }
      if (order === 'script' || order === 'extension') {
        await page.click('#tsd-panel-close');
        await page.locator('.mes[mesid="2"] .mes_text').scrollIntoViewIfNeeded();
        for (const action of ['unchanged', 'edit', 'merge', 'replace', 'delete']) {
          const beforeSaves = await page.evaluate(() => saves);
          const gap = action === 'unchanged' ? '\n\n' : '\n \t\n';
          await page.evaluate(async gap => {
            messages[2].mes = '前甲' + gap + '乙后';
            const area = document.querySelector('.mes[mesid="2"] .mes_text');
            area.innerHTML = gap === '\n\n' ? '前甲<br>乙后' : '<p>前甲</p><p>乙后</p>';
            area.scrollIntoView({block:'center', behavior:'instant'});
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            selectText('.mes[mesid="2"] .mes_text', 1, 3);
          }, gap);
          await page.waitForFunction(() => !document.querySelector('#tsd-toolbar').hidden);
          if (action === 'delete') {
            await page.click('#tsd-delete');
            await page.click('#tsd-accept');
          } else if (action === 'replace') {
            await page.click('#tsd-replace');
            await page.locator('.tsd-phrase-use').first().click();
          } else {
            await page.click('#tsd-inline-edit');
            const input = page.locator('.tsd-inline-input');
            assert.equal(await input.textContent({timeout:3000}), '甲\n乙');
            const lines = await input.evaluate(el => {
              const area = el.closest('.mes_text');
              const walker = document.createTreeWalker(area, NodeFilter.SHOW_TEXT);
              const tops = [];
              while (walker.nextNode()) {
                const node = walker.currentNode;
                for (let i = 0; i < node.length; i++) {
                  if (!'前甲乙后'.includes(node.data[i])) continue;
                  const range = document.createRange();
                  range.setStart(node, i); range.setEnd(node, i + 1);
                  tops.push(Math.round(range.getBoundingClientRect().top));
                }
              }
              return tops;
            });
            assert.equal(lines.length, 4);
            assert.equal(lines[0], lines[1]);
            assert.equal(lines[2], lines[3]);
            assert.ok(lines[2] > lines[1]);
            if (action === 'edit') {
              await page.evaluate(() => selectText('.tsd-inline-input', 2, 3));
              await page.keyboard.insertText('丁');
              await page.evaluate(() => selectText('.tsd-inline-input', 0, 1));
              await page.keyboard.insertText('丙');
            }
            if (action === 'merge') {
              await page.evaluate(() => selectText('.tsd-inline-input', 1, 2));
              await page.keyboard.press('Backspace');
            }
            await page.click('#tsd-inline-save');
            // Wait for keyboard/scroll protection to release before replacing the fixture.
            await page.waitForFunction(() => !document.scrollingElement.style.overflowAnchor);
          }
          assert.equal(await page.evaluate(() => saves), beforeSaves + Number(action !== 'unchanged'), action);
          const result = {unchanged:'甲'+gap+'乙', edit:'丙'+gap+'丁', merge:'甲乙', replace:'测试词条', delete:''};
          assert.equal(await page.evaluate(() => messages[2].mes), '前' + result[action] + '后', action);
        }
        // Automatic preview must interrupt even an immediate delete.
        await page.evaluate(() => {
          const toggle = document.querySelector('#tsd-delete-confirm');
          toggle.checked = false;
          toggle.dispatchEvent(new Event('change'));
        });
        for (const action of ['delete', 'replace', 'inline-edit']) {
          const before = await page.evaluate(() => {
            messages[2].mes = '前甲**乙**丙后';
            const area = document.querySelector('.mes[mesid="2"] .mes_text');
            area.innerHTML = '前甲<strong>乙</strong>丙后';
            area.scrollIntoView({block:'center'});
            selectText('.mes[mesid="2"] .mes_text', 1, 4);
            return saves;
          });
          await page.click('#tsd-' + action);
          const raw = page.locator('.tsd-raw');
          await raw.waitFor({timeout:3000});
          await page.waitForFunction(() => document.querySelector('#tsd-eye').getAttribute('aria-pressed') === 'true');
          const toast = await page.locator('#tsd-notice').boundingBox();
          const screen = page.viewportSize();
          assert.ok(Math.abs(toast.y + toast.height / 2 - screen.height / 4) < 2);
          assert.ok(Math.abs(toast.x + toast.width / 2 - screen.width / 2) < 2);
          assert.equal(await page.locator('#tsd-notice').evaluate(el => getComputedStyle(el).pointerEvents), 'none');
          assert.equal(await raw.textContent(), '前甲**乙**丙后');
          assert.deepEqual(await raw.locator('.tsd-source-diff').allTextContents(), ['**', '**']);
          assert.equal(await page.evaluate(() => getSelection().toString()), '甲**乙**丙');
          assert.equal(await page.evaluate(() => saves), before);
          assert.equal(await page.locator('#tsd-confirm:visible,#tsd-panel:visible,.tsd-inline-input').count(), 0);
          if (action === 'inline-edit') {
            await page.click('#tsd-inline-edit');
            assert.equal(await page.locator('.tsd-inline-input').textContent(), '甲**乙**丙');
            await page.click('#tsd-inline-cancel');
            await page.waitForFunction(() => !document.scrollingElement.style.overflowAnchor);
            await page.click('#tsd-float');
          } else if (action === 'delete') {
            await page.click('#tsd-delete');
            await page.waitForFunction(() => messages[2].mes === '前后', null, {timeout:3000});
            assert.equal(await page.evaluate(() => saves), before + 1);
            await page.click('#tsd-float');
          } else {
            const diff = raw.locator('.tsd-source-diff').first();
            const style = await diff.evaluate(el => ({
              background: getComputedStyle(el).backgroundColor,
              line: getComputedStyle(el).textDecorationLine,
              selected: getComputedStyle(el, '::selection').backgroundColor,
            }));
            assert.equal(style.background, 'rgba(0, 0, 0, 0)');
            assert.equal(style.line, 'none');
            assert.match(style.selected, /^rgba\(.+, 0\.[234]\d*\)$/);
            await page.evaluate(() => selectText('.tsd-raw', 1, 3));
            assert.equal(await page.evaluate(() => getSelection().toString()), '甲*');
            await page.evaluate(() => getSelection().removeAllRanges());
            await page.waitForFunction(() => !document.querySelector('.tsd-source-diff'), null, {timeout:3000});
            assert.equal(await raw.textContent(), '前甲**乙**丙后');
            await page.evaluate(() => selectText('.tsd-raw', 1, 8));
            assert.equal(await raw.locator('.tsd-source-diff').count(), 0);
            await page.click('#tsd-eye');
          }
          assert.equal(await raw.count(), 0);
        }
        for (const hidden of ['<!-- wc: 560/1500 -->', '未显示的段落'.repeat(800)]) {
          const beforePreview = await page.evaluate(hidden => {
            messages[2].mes = '前甲\n\n' + hidden + '\n\n乙后';
            const area = document.querySelector('.mes[mesid="2"] .mes_text');
            area.innerHTML = '<p>前甲</p>' + (hidden.startsWith('<!--') ? hidden : '') + '<p>乙后</p>';
            area.scrollIntoView({block:'center', behavior:'instant'});
            selectText('.mes[mesid="2"] .mes_text', 1, 3);
            return saves;
          }, hidden);
          await page.click('#tsd-delete');
          await page.locator('.tsd-raw').waitFor({timeout:3000});
          assert.equal(await page.evaluate(() => getSelection().toString()), '甲\n\n' + hidden + '\n\n乙');
          assert.deepEqual(await page.locator('.tsd-raw .tsd-source-diff').allTextContents(), [hidden]);
          assert.equal(await page.evaluate(() => saves), beforePreview);
          await page.click('#tsd-eye');
        }
        const duplicateSaves = await page.evaluate(() => {
          messages[2].mes = '左甲隐藏乙。右甲乙。';
          const area = document.querySelector('.mes[mesid="2"] .mes_text');
          area.textContent = '左甲乙。右甲乙。';
          area.scrollIntoView({block:'center',behavior:'instant'});
          selectText('.mes[mesid="2"] .mes_text', 1, 3);
          return saves;
        });
        await page.click('#tsd-delete');
        await page.locator('.tsd-raw').waitFor({timeout:3000});
        assert.equal(await page.evaluate(() => saves), duplicateSaves);
        assert.equal(await page.evaluate(() => getSelection().toString()), '甲隐藏乙');
        await page.click('#tsd-eye');
        // Reproduce switching in a themed, independently scrolling chat.
        for (const action of ['delete', 'eye', 'scroll', 'tail', 'away', 'long']) {
          const before = await page.evaluate(action => {
            const chat = document.querySelector('#chat');
            chat.style.cssText = 'height:420px;overflow-y:auto;scroll-behavior:smooth';
            chat.scrollIntoView({block:'center', behavior:'instant'});
            const area = document.querySelector('.mes[mesid="2"] .mes_text');
            const lines = Array.from({length:52}, (_,i) => '段落编号' + i + '，正文内容足够长。');
            lines[18] = '水声变得清晰了些。';
            lines[19] = '一墙之隔的卫生间里。';
            area.innerHTML = lines.map(t => '<p style="margin:6px 0">' + t + '</p>').join('');
            const first = area.children[18].firstChild, last = area.children[19].firstChild;
            lines.splice(19, 0, action === 'long' ? '隐藏文字'.repeat(800) : '<!-- wc: 560/1500 -->');
            messages[2].mes = lines.join('\n\n');
            const range = document.createRange();
            range.setStart(first, 1); range.setEnd(last, 4);
            window.originalLine = range.cloneRange();
            const top = () => range.getClientRects()[0].top;
            chat.scrollTo({top:chat.scrollTop + top() - chat.getBoundingClientRect().top - 73, behavior:'instant'});
            getSelection().removeAllRanges(); getSelection().addRange(range);
            return top();
          }, action);
          await page.click(action === 'eye' ? '#tsd-eye' : '#tsd-delete');
          await page.locator('.tsd-raw').waitFor({timeout:3000});
          const rawY = await page.evaluate(async () => {
            await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
            window.previewLine = getSelection().getRangeAt(0).cloneRange();
            return previewLine.getClientRects()[0].top;
          });
          assert.ok(Math.abs(rawY - before) < 2, action + ' opened at ' + rawY + ' instead of ' + before);
          if (action === 'eye') await page.click('#tsd-eye');
          else {
            await page.evaluate(() => getSelection().removeAllRanges());
            await page.locator('#tsd-float').waitFor({timeout:3000});
            assert.ok(Math.abs(await page.evaluate(() => previewLine.getClientRects()[0].top) - before) < 2);
            if (action === 'tail') await page.evaluate(() => {
              const chat = document.querySelector('#chat');
              chat.scrollBy({top:145, behavior:'instant'});
              const last = previewLine.getClientRects();
              window.awayY = last[last.length - 1].top;
              originalLine.setStart(originalLine.endContainer, 0);
            });
            if (action === 'away') await page.evaluate(() => {
              const walker = document.createTreeWalker(document.querySelector('.tsd-raw'), NodeFilter.SHOW_TEXT);
              const needle = '段落编号36';
              while (walker.nextNode()) {
                const node = walker.currentNode, index = node.data.indexOf(needle);
                if (index < 0) continue;
                const range = document.createRange();
                range.setStart(node, index); range.setEnd(node, index + 1);
                const chat = document.querySelector('#chat');
                chat.scrollBy({top:range.getBoundingClientRect().top - chat.getBoundingClientRect().top - 200,behavior:'instant'});
                window.awayY = range.getBoundingClientRect().top;
                originalLine.selectNodeContents(document.querySelector('.mes[mesid="2"] .mes_text').children[36].firstChild);
                break;
              }
            });
            if (action === 'scroll') await page.evaluate(() => document.querySelector('#chat').scrollBy({top:35,behavior:'instant'}));
            await page.click('#tsd-float');
          }
          await page.waitForFunction(() => !document.querySelector('.tsd-raw'));
          const restored = await page.evaluate(async () => {
            await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
            return originalLine.getClientRects()[0].top;
          });
          const expectedY = ['away','tail'].includes(action) ? await page.evaluate(() => awayY) : before - (action === 'scroll' ? 35 : 0);
          assert.ok(Math.abs(restored - expectedY) < 2, action + ' returned at ' + restored + ' instead of ' + expectedY);
        }
        await page.evaluate(() => { document.querySelector('#chat').style.cssText = ''; });
        await page.evaluate(() => {
          messages[2].mes = '重复重复';
          const area = document.querySelector('.mes[mesid="2"] .mes_text');
          area.textContent = '重复';
          area.scrollIntoView({block:'center', behavior:'instant'});
          selectText('.mes[mesid="2"] .mes_text', 0, 2);
        });
        await page.click('#tsd-delete');
        assert.equal(await page.locator('.tsd-raw').textContent(), '重复重复');
        assert.equal(await page.evaluate(() => getSelection().toString()), '');
        assert.equal(await page.locator('.tsd-source-diff').count(), 0);
        assert.match(await page.locator('#tsd-notice').textContent(), /重新选择/);
        await page.click('#tsd-float');
        await require('./endpoint-selection.cjs')(page, expected);
      }
      if (order === 'script' || order === 'extension') {
        await page.evaluate(() => {
          document.querySelector('#extensions_menu').style.display = '';
          if (window.qrAssistantExtensionApi) {
            persistedSettings.quickReplyV2.isCombined = true;
            document.getElementById('qr--bar').remove();
          }
        });
        if (order === 'extension') await page.waitForFunction(() => document.querySelector('#qr--bar #m61-selection-helper-settings'));
        await wand.click();
        await page.locator('#tsd-persistent-eye').check();
        await page.click('#tsd-panel-close');
        await page.setViewportSize({ width: 390, height: 800 });
        await page.evaluate(() => {
          getSelection().removeAllRanges();
          document.querySelector('.mes[mesid="2"]').scrollIntoView({ block: 'center' });
        });
        const eye = page.locator('#tsd-float');
        await eye.waitFor({ timeout: 3000 });
        const dragEye = async (x, y) => {
          const box = await eye.boundingBox();
          await page.mouse.move(Math.max(5, Math.min(385, box.x + box.width / 2)), box.y + box.height / 2);
          await page.mouse.down();
          await page.mouse.move(x, y, { steps: 5 });
          await page.mouse.up();
          await page.mouse.move(190, 100);
        };
        const checkDock = async side => {
          await page.waitForFunction(side => {
            const r = document.querySelector('#tsd-float').getBoundingClientRect();
            return r.width > 0 && Math.abs(r.left + r.width / 2 - (side === 'left' ? 0 : innerWidth)) < 1;
          }, side, { timeout: 2000 });
        };
        await dragEye(40, 280);
        await checkDock('left');
        assert.equal(await page.locator('.tsd-raw').count(), 0);
        await dragEye(190, 310);
        assert.ok(Math.abs((await eye.boundingBox()).x - 176) < 18);
        const touch = await page.context().newCDPSession(page);
        const sendTouch = (type, x, y) => touch.send('Input.dispatchTouchEvent', {
          type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }],
        });
        const middle = await eye.boundingBox();
        await sendTouch('touchStart', middle.x + middle.width / 2, middle.y + middle.height / 2);
        await sendTouch('touchMove', 350, 360);
        await sendTouch('touchEnd');
        await checkDock('right');
        const savedTop = (await eye.boundingBox()).y;
        await page.evaluate(() => { document.querySelector('#extensions_menu').style.display = ''; });
        await wand.click();
        await qr.uncheck();
        if (order === 'extension') assert.equal(await page.locator('#qr--bar').count(), 0);
        await page.evaluate(() => __tavernSelectionDeleteV1());
        if (order === 'script') await page.addScriptTag({ content: source });
        else await page.evaluate(() => import('/scripts/extensions/third-party/fixture/src/extension-entry.mjs?restart'));
        await page.evaluate(() => { document.querySelector('#extensions_menu').style.display = ''; });
        await wand.press('Enter');
        assert.equal(await qr.isChecked(), false);
        assert.equal(await page.locator('#m61-selection-helper-settings').count(), 0);
        if (order === 'script') assert.equal(await page.evaluate(() => buttons.find(b => b.name === '选中文字助手设置').visible), false);
        await qr.check();
        await page.click('#tsd-panel-close');
        await page.setViewportSize({ width: 460, height: 800 });
        await checkDock('right');
        assert.ok(Math.abs((await eye.boundingBox()).y - savedTop) < 1);
        await sendTouch('touchStart', 454, savedTop + 14);
        await sendTouch('touchEnd');
        await page.locator('.tsd-raw').first().waitFor({ timeout: 3000 });
        await touch.detach();
        await page.evaluate(() => { document.querySelector('#extensions_menu').style.display = ''; });
        await wand.click();
        await page.locator('#tsd-persistent-eye').uncheck();
        await page.click('#tsd-panel-close');
        await eye.waitFor({ state: 'hidden', timeout: 3000 });
      }
      assert.deepEqual(errors, []);
      await page.evaluate(() => __tavernSelectionDeleteV1());
      assert.equal(await page.locator('#tsd-toolbar').count(), 0);
      assert.equal(await page.locator('#m61-selection-helper-settings').count(), 0);
      if (expected === 'extension') assert.equal(await page.evaluate(() => qrAssistantExtensionApi.length), 0);
      assert.equal(await page.locator('#m61-selection-helper-wand').count(), 0);
      await page.close();
      console.log(`PASS ${order}: shared settings, single instance, deletion/save, cleanup${expected === 'extension' ? ', in-panel native update' : ''}`);
    }
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => server.close());
