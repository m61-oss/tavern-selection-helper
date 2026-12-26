const assert = require('node:assert/strict');

module.exports = async function testEndpointSelection(page, kind) {
  const pin = page.locator('#tsd-pin');
  const selector = '.mes[mesid="2"] .mes_text';
  const marked = () => page.evaluate(() => CSS.highlights.has('tsd-head'));
  const select = async (start, end, area = selector) => {
    await page.evaluate(([area, start, end]) => {
      selectText(area, start, end);
      const rect = getSelection().getRangeAt(0).getBoundingClientRect();
      window.scrollBy({top:rect.top - innerHeight / 2, behavior:'instant'});
    }, [area, start, end]);
    await page.locator('#tsd-toolbar').waitFor({timeout:3000});
  };
  const click = async label => {
    await pin.waitFor({timeout:3000});
    assert.equal(await pin.textContent(), label);
    const layout = await pin.evaluate(button => {
      const icon = button.querySelector('i'), badge = button.querySelector('.tsd-pin-badge');
      const box = button.getBoundingClientRect(), glyph = icon.getBoundingClientRect();
      return {
        dx: glyph.left + glyph.width / 2 - box.left - box.width / 2,
        dy: glyph.top + glyph.height / 2 - box.top - box.height / 2,
        size: getComputedStyle(icon).fontSize,
        sibling: getComputedStyle(document.querySelector('#tsd-inline-edit i')).fontSize,
        badge: badge.getBoundingClientRect().height,
      };
    });
    assert.ok(Math.abs(layout.dx) < 0.5 && Math.abs(layout.dy) < 0.5, JSON.stringify(layout));
    assert.equal(layout.size, layout.sibling);
    assert.ok(layout.badge > 0 && layout.badge <= 8.5);
    await pin.click({timeout:3000});
  };
  const text = '开始甲乙' + '隔着许多行的文字。'.repeat(100) + '丙丁结束';
  const last = text.length - 4;
  const saves = await page.evaluate(text => {
    messages[2].mes = text; render(2);
    document.documentElement.style.setProperty('--SmartThemeQuoteColor', '#6d80b4');
    return window.saves;
  }, text);
  for (const reverse of [false, true]) {
    const a = reverse ? last : 2, b = reverse ? 2 : last;
    await select(a, a + 2);
    await click('头');
    assert.equal(await marked(), true);
    assert.equal(await page.evaluate(() => getSelection().isCollapsed), true);
    assert.equal(await page.locator('#tsd-notice').isVisible(), !reverse);
    if (!reverse) {
      assert.match(await page.locator('#tsd-notice').textContent(), /再次点击高亮区域/);
      assert.equal(await page.evaluate(() => persistedSettings.m61SelectionHelper.pinHintSeen), true);
    }
    await select(b, b + 2);
    const y = await page.evaluate(() => scrollY);
    await click('尾');
    await page.waitForFunction(() => !document.querySelector('#tsd-toolbar').hidden);
    assert.equal(await page.evaluate(() => getSelection().toString()), text.slice(2, -2));
    assert.equal(await page.evaluate(() => scrollY), y);
    assert.equal(await marked(), false);
    assert.equal(await pin.textContent(), '头');
    assert.equal(await pin.isVisible(), true);
    assert.equal(await page.locator(selector).innerHTML(), text);
  }
  await select(2, 4);
  await click('头');
  const point = await page.evaluate(() => {
    const rect = [...CSS.highlights.get('tsd-head')][0].getClientRects()[0];
    return [rect.left + 4, rect.top + rect.height / 2];
  });
  await page.mouse.click(...point);
  assert.equal(await marked(), false);
  assert.equal(await page.locator('#tsd-notice').isVisible(), false);
  await select(2, 4);
  await click('头');
  await select(0, 2, '.mes[mesid="0"] .mes_text');
  assert.equal(await marked(), false);
  assert.equal(await pin.textContent(), '头');

  await select(2, 4);
  await click('头');
  await select(6, 8);
  await page.click('#tsd-eye');
  assert.equal(await marked(), false);
  await select(1, 5, '.tsd-raw');
  await click('头');
  await select(3, 7, '.tsd-raw');
  await click('尾');
  assert.equal(await page.evaluate(() => getSelection().toString()), text.slice(1, 7));
  await page.click('#tsd-eye');
  // Joining across paragraph nodes must use the actual source boundaries.
  await page.evaluate(() => {
    const confirm = document.querySelector('#tsd-delete-confirm');
    confirm.checked = true;
    confirm.dispatchEvent(new Event('change'));
    messages[2].mes = '前甲乙\n \n丙丁后';
    document.querySelector('.mes[mesid="2"] .mes_text').innerHTML = '<p>前甲乙</p><p>丙丁后</p>';
  });
  await select(1, 3);
  await click('头');
  await select(4, 5);
  await click('尾');
  await page.click('#tsd-delete');
  assert.equal(await page.locator('#tsd-preview').textContent(), '甲乙\n \n丙丁');
  await page.click('#tsd-cancel');
  await page.evaluate(text => { messages[2].mes = text; render(2); }, text);
  for (const action of ['delete', 'inline-edit', 'replace']) {
    await select(2, 4);
    await click('头');
    await select(6, 8);
    await page.click('#tsd-' + action);
    assert.equal(await marked(), false);
    if (action === 'delete') {
      assert.equal(await page.locator('#tsd-preview').textContent(), text.slice(6, 8));
      await page.click('#tsd-cancel');
    } else if (action === 'inline-edit') {
      assert.equal(await page.locator('.tsd-inline-input').textContent(), text.slice(6, 8));
      await page.click('#tsd-inline-cancel');
      await page.waitForFunction(() => !document.scrollingElement.style.overflowAnchor);
    } else {
      await page.evaluate(() => document.querySelector('#tsd-panel-close').click());
    }
  }
  await select(2, 4);
  await click('头');
  await select(6, 8);
  await page.evaluate(() => { messages[2].mes += '已变化'; });
  await click('尾');
  assert.equal(await marked(), false);
  assert.equal(await page.evaluate(() => getSelection().toString()), text.slice(6, 8));
  await page.evaluate(text => { messages[2].mes = text; render(2); }, text);
  await select(2, 4);
  await click('头');
  await page.evaluate(() => emit('swipe'));
  assert.equal(await marked(), false);
  await select(2, 4);
  await click('头');
  if (kind === 'extension') await page.click('#m61-selection-helper-settings');
  else await page.evaluate(() => openSettings());
  const toggle = page.locator('#tsd-enable-pin');
  assert.equal(await toggle.isChecked(), true);
  await toggle.uncheck({force:true});
  assert.equal(await marked(), false);
  assert.equal(await page.evaluate(() => persistedSettings.m61SelectionHelper.pinEnabled), false);
  await page.click('#tsd-panel-close');
  await select(2, 4);
  assert.equal(await pin.isVisible(), false);
  assert.equal(await page.evaluate(() => window.saves), saves);
};
