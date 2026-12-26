const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = path.join(__dirname, '../selection-helper.js');
const core = fs.existsSync(source) ? require(source) : {};

test('history expands the exact changed occurrence and retains closing quotation marks', () => {
  const text = '前一句。\n“你好！”她问。后一句。';
  const start = text.indexOf('你好');
  assert.deepEqual(core.historyPair(text, start, start + 2, '您好'), {
    before: '“你好！”她问。', after: '“您好！”她问。',
  });
  assert.deepEqual(core.historyPair('“你好！”\n再见。', 1, 3, '您好'), {
    before: '“你好！”', after: '“您好！”',
  });
});

test('history follows a sentence over a line break after a comma and stops at a blank line', () => {
  const text = '前一段，\n\n他走到窗边，\n望着街上的灯光。下一句。';
  const start = text.indexOf('窗边');
  assert.deepEqual(core.historyPair(text, start, start + 2, '门边'), {
    before: '他走到窗边，\n望着街上的灯光。', after: '他走到门边，\n望着街上的灯光。',
  });
});

test('history keeps multi-sentence dialogue with its surrounding speech cues', () => {
  const text = '前一句。她问：“你真的要走？现在就走？”说完便沉默了。后一句。';
  const start = text.indexOf('现在');
  assert.deepEqual(core.historyPair(text, start, start + 2, '今晚'), {
    before: '她问：“你真的要走？现在就走？”说完便沉默了。',
    after: '她问：“你真的要走？今晚就走？”说完便沉默了。',
  });
});

test('history includes neighboring context when deleting a sentence boundary', () => {
  assert.deepEqual(core.historyPair('他笑了。他点头。', 3, 4, '，'), {
    before: '他笑了。他点头。', after: '他笑了，他点头。',
  });
});

test('history preserves sentence merges and stops at surrounding HTML tags', () => {
  const text = '<div title="hello!">他说。她笑了。末句。</div>';
  const start = text.indexOf('他说');
  assert.deepEqual(core.historyPair(text, start, start + '他说。她笑了。'.length, '他说，她笑了。'), {
    before: '他说。她笑了。', after: '他说，她笑了。',
  });
  const html = '<p title="Hi!">没有标点</p>';
  const offset = html.indexOf('标点');
  assert.deepEqual(core.historyPair(html, offset, offset + 2, '句号'), {
    before: '没有标点', after: '没有句号',
  });
});

test('unique selection ignores changed surrounding paragraphs and adjacent tags', () => {
  const raw = '<hidden>old heading</hidden>\n<content>我笑了。</content>\nold ending';
  const shown = '全新的标题\n\n我笑了。\n\n全新的结尾';
  const from = shown.indexOf('我');
  assert.deepEqual(core.locateContext(raw, shown, from, from + 1), {start:raw.indexOf('我'),end:raw.indexOf('我')+1});
});
test('duplicate selection expands within its paragraph before unrelated context', () => {
  const raw = '<a>左边我笑了。</a>\n<content>右边我哭了。</content>';
  const shown = '不相关的改写\n\n右边我哭了。\n\n左边我笑了。';
  const from = shown.indexOf('我');
  assert.deepEqual(core.locateContext(raw, shown, from, from + 1), {start:raw.indexOf('我哭'),end:raw.indexOf('我哭')+1});
});
test('cross-paragraph selection requires an identical contiguous source slice', () => {
  const selected = '我笑了。\n\n他转过身。';
  const raw = '<content>' + selected + '</content>旧结尾';
  assert.deepEqual(core.locateContext(raw, selected + '\n\n新结尾', 0, selected.length), {start:9,end:9+selected.length});
  assert.equal(core.locateContext('我笑了。\n</content>\n<content>\n他转过身。', selected, 0, selected.length), null);
});

test('context alignment locates unchanged text beside hidden tags', () => {
  assert.equal(typeof core.locateContext, 'function');
  assert.deepEqual(core.locateContext('<content>\n我笑了。', '我笑了。', 0, 1), {start:10,end:11});
  assert.equal(core.locateContext('我笑了。我笑了。','我笑了。',0,1),null);
  assert.deepEqual(core.locateContext('她哭了。然后我笑了。','她哭了。然后我笑了。',7,8),{start:7,end:8});
  assert.equal(core.locateContext('我笑了。','她笑了。',0,1),null);
  assert.equal(core.locateContext('我<tag>笑了','我笑了',0,2),null);
});
test('context alignment keeps duplicates distinct and refuses uncertain ranges', () => {
  assert.deepEqual(core.locateContext('<content>我哭了。我笑了。</content>', '我哭了。我笑了。',4,5),{start:13,end:14});
  assert.equal(core.locateContext('abcabc','abc',0,3),null);
  assert.equal(core.locateContext('aXb','ab',0,2),null);
  assert.equal(core.locateContext('abc','axc',1,2),null);
  assert.deepEqual(core.locateContext('a'.repeat(2000)+'b','a'.repeat(2000),0,1),{start:0,end:1});
});
test('long whole body maps at the selected occurrence inside simple outer tags', () => {
  const body = '我笑了。'.repeat(650);
  assert.deepEqual(core.locateContext('<content>'+body+'</content>',body+'\n\n',1200,1201),{start:1209,end:1210});
  assert.equal(core.locateContext('<content>我笑了。我笑了。</content>','我笑了。\n\n',0,1),null);
});

test('uses exact offsets, not first occurrence of repeated text', () => {
  assert.equal(typeof core.deleteSlice, 'function');
  assert.equal(core.deleteSlice('你好，你好！', 3, 5), '你好，！');
});
test('preview positioning can select changed text without permitting deletion', () => {
  assert.deepEqual(core.locateContext('我笑了。','她笑了。',0,1,true),{start:0,end:1});
  assert.equal(core.locateContext('我笑了。','她笑了。',0,1),null);
  assert.deepEqual(core.locateContext('<story>我哭了。我笑了。</story>','我哭了。我笑了。',4,5,true),{start:11,end:12});
  assert.equal(core.locateContext('我笑了。我笑了。','我笑了。',0,1,true),null);
});
test('long messages locate local text without a whole-message matrix', () => {
  const before = '背景。'.repeat(1200), after = '后文。'.repeat(1200);
  const local = '窗外下着雨，小明说：我今天想出去走走。门口放着伞。';
  const shown = before + local + after;
  const raw = '<story class="body">' + before + local + after + '</story>';
  const from = shown.indexOf('我今天');
  assert.deepEqual(core.locateContext(raw, shown, from, from + 1), {start:from + 20,end:from + 21});
  const changed = shown.replace('小明说', '小明轻声说');
  const at = changed.indexOf('我今天');
  assert.deepEqual(core.locateContext(raw, changed, at, at + 1), {start:from + 20,end:from + 21});
  const replaced = changed.replace('我今天', '她今天');
  assert.equal(core.locateContext(raw, replaced, at, at + 1), null);
  assert.equal(core.locateContext(before + local + local + after, before + local + after, from, from + 1), null);
});
test('refuses transformed display text', () => {
  assert.equal(typeof core.canMap, 'function');
  assert.equal(core.canMap('**hello**', 'hello'), false);
  assert.equal(core.canMap('a\nb', 'ab'), false);
  assert.equal(core.canMap('你好，你好！', '你好，你好！'), true);
});
test('rejects collapsed, invalid and surrogate-splitting offsets', () => {
  assert.equal(typeof core.deleteSlice, 'function');
  for (const [a, b] of [[1, 1], [-1, 2], [0, 99], [0.5, 2], [2, 3]]) {
    assert.throws(() => core.deleteSlice('a😀b', a, b));
  }
  assert.equal(core.deleteSlice('a😀b', 1, 3), 'ab');
});
test('guards chat, character, message identity, swipe, source and edit state', () => {
  assert.equal(typeof core.sameSnapshot, 'function');
  const a = { chat: 'a', character: 'x', group: null, id: 2, swipe: 0, text: 'hello', token: {}, editing: false };
  assert.equal(core.sameSnapshot(a, { ...a }), true);
  for (const patch of [{ chat: 'b' }, { character: 'y' }, { group: 'g' }, { id: 3 }, { swipe: 1 }, { text: 'changed' }, { token: {} }, { editing: true }]) {
    assert.equal(core.sameSnapshot(a, { ...a, ...patch }), false);
  }
});
test('keeps toolbar and floating eye within the visual viewport', () => {
  assert.equal(typeof core.clampPoint, 'function');
  assert.deepEqual(core.clampPoint(-20, 999, 90, 44, { left: 0, top: 0, width: 390, height: 650 }), { x: 8, y: 598 });
  assert.deepEqual(core.clampPoint(999, -20, 44, 44, { left: 20, top: 30, width: 300, height: 500 }), { x: 268, y: 38 });
});

test('native button group visibility supports display contents themes', () => {
  assert.equal(typeof core.nativeButtonGroupVisible, 'function');
  assert.equal(core.nativeButtonGroupVisible(true, []), true);
  assert.equal(core.nativeButtonGroupVisible(false, [false, true]), true);
  assert.equal(core.nativeButtonGroupVisible(false, [false, false]), false);
  assert.equal(core.nativeButtonGroupVisible(false, []), false);
  assert.equal(core.nativeButtonGroupVisible(false, null), null);
});

test('selection toolbar avoidance gap is controlled only by its setting', () => {
  assert.equal(typeof core.selectionToolbarGap, 'function');
  assert.equal(core.selectionToolbarGap(false), 0);
  assert.equal(core.selectionToolbarGap(true), 44);
});

test('paragraph whitespace maps to original offsets without consuming adjacent text', () => {
  for (const gap of ['\n\n', '\n \t\n', '\r\n\r\n', '\n\n\n', '\u00a0', '  ']) {
    const raw = '前甲' + gap + '乙后';
    const shown = '前甲\n\n乙后\n\n';
    const span = core.locateRenderedText(raw, shown, 1, 5);
    assert.deepEqual(span, {start:1,end:raw.length - 1});
    assert.equal(core.deleteSlice(raw, span.start, span.end), '前后');
  }
});
test('whitespace matching distinguishes repeated paragraphs and refuses hidden content', () => {
  const shown = '甲\n\n乙';
  for (const raw of ['甲\n<tag>\n乙', '甲\n\u200b\n乙', '甲 \n乙甲\t乙', '甲乙'])
    assert.equal(core.locateRenderedText(raw, shown, 0, shown.length), null);
  const raw = '甲\n\n乙和甲\n \n乙';
  assert.deepEqual(core.locateRenderedText(raw, '甲\n\n乙和甲\n\n乙', 5, 9), {start:5,end:10});
});

test('normal editing displays one break per paragraph and restores untouched source gaps', () => {
  const raw = '甲\n \t\n乙\r\n\r\n丙   丁';
  const edit = core.inlineSpacing(raw, '甲\n\n乙\n\n丙 丁');
  assert.equal(edit.display, '甲\n乙\n丙 丁');
  assert.equal(edit.read(edit.display), raw);
  assert.equal(edit.read('改\n乙\n另 丁'), '改\n \t\n乙\r\n\r\n另   丁');
  assert.equal(edit.read('改乙\n另 丁'), '改乙\r\n\r\n另   丁');
  assert.equal(edit.read('改乙\n另丁'), '改乙\r\n\r\n另丁');
  assert.equal(edit.read('改乙\n\n另丁'), '改乙\r\n\r\n\n另丁');
});
test('a visible space does not expose raw paragraph breaks', () => {
  const edit = core.inlineSpacing('甲\n\n乙', '甲 乙');
  assert.equal(edit.display, '甲 乙');
  assert.equal(edit.read('甲丙'), '甲丙');
});

test('edits far apart retain the intervening original paragraph gap', () => {
  const middle = '长'.repeat(500);
  const edit = core.inlineSpacing('甲' + middle + '\n \n乙', '甲' + middle + '\n\n乙');
  assert.equal(edit.read('丙' + middle + '\n丁'), '丙' + middle + '\n \n丁');
});

test('automatic preview marks only hidden or changed source characters', () => {
  const source = '前甲**乙**丙后';
  const loc = core.previewSelection(source, '前甲乙丙后', 1, 4);
  assert.deepEqual(loc, { start:1, end:8, differences:[[2,4],[5,7]] });
  assert.deepEqual(core.previewSelection('前甲旧丙后', '前甲新丙后', 1, 4),
    { start:1, end:4, differences:[[2,3]] });
  assert.equal(core.previewSelection('重复重复', '重复', 0, 2), null);
  assert.equal(core.locateRenderedText(source, '前甲乙丙后', 1, 4), null);
});
test('preview skips spacing differences and maps long local context back to full offsets', () => {
  const prefix = '起'.repeat(1800) + '独一无二的开头有十二个字符。';
  const tail = '后文足够长以作为唯一的右侧参照。';
  const a = '甲\n \n乙**丙**丁', b = '甲\n\n乙丙丁';
  const loc = core.previewSelection(prefix+a+tail, prefix+b+tail, prefix.length, prefix.length+b.length);
  assert.deepEqual(loc, { start:prefix.length, end:prefix.length+a.length,
    differences:[[prefix.length+5,prefix.length+7],[prefix.length+8,prefix.length+10]] });
});

test('preview restores a cross-paragraph selection around hidden word counts without enabling edits', () => {
  const count = '<!-- wc: 560/1500 -->';
  const a = '了些，哗啦啦地一直没停。', b = '一墙之隔的卫生间里，被姜桐奉为';
  for (const prefix of ['水声变得清晰', '长文'.repeat(1200) + '水声变得清晰']) {
    const source = prefix + a + '\n\n' + count + '\n\n' + b + '沉稳典范';
    const shown = prefix + a + '\n\n' + b + '沉稳典范\n\n';
    const from = prefix.length, to = shown.indexOf('沉稳');
    const at = source.indexOf(count);
    assert.equal(core.locateRenderedText(source, shown, from, to), null);
    assert.deepEqual(core.previewSelection(source, shown, from, to),
      {start:from, end:source.indexOf('沉稳'), differences:[[at, at + count.length]]});
  }
});
test('only comments inside the selection are highlighted, including adjacent comments', () => {
  const tag = '<!-- wc -->';
  const raw = tag + '甲\n' + tag + tag + '\n乙' + tag;
  const at = tag.length + 2;
  assert.deepEqual(core.previewSelection(raw, '甲\n\n乙', 0, 4), {
    start: tag.length, end: raw.length - tag.length, differences:[[at, at + tag.length * 2]],
  });
  assert.equal(core.previewSelection(raw + raw, '甲\n\n乙', 0, 4), null);
});

test('preview uses both endpoints regardless of the hidden format or its length', () => {
  const left = '今天天气很好。', right = '我准备出门。';
  for (const hidden of ['任意被隐藏的文本', '<status>心情：晴</status>', '很长的隐藏段落'.repeat(1800)]) {
    const source = left + '\n\n' + hidden + '\n\n' + right;
    const shown = left + '\n\n' + right;
    assert.deepEqual(core.previewSelection(source, shown, 0, shown.length),
      { start:0, end:source.length, differences:[[left.length+2,source.length-right.length-2]] });
    assert.equal(core.locateRenderedText(source, shown, 0, shown.length), null);
  }
});
test('preview resolves repeated endpoints with outside context and never chooses a duplicate region', () => {
  const gap = '藏'.repeat(4800);
  const raw = '前甲' + gap + '乙后；另甲' + gap + '乙尾';
  const shown = '前甲乙后；另甲乙尾';
  assert.deepEqual(core.previewSelection(raw, shown, 6, 8),
    {start:raw.indexOf('另')+1, end:raw.length-1, differences:[[raw.indexOf('另')+2,raw.length-2]]});
  assert.equal(core.previewSelection(raw, '甲乙', 0, 2), null);
});
test('preview keeps shared middle text between two large hidden blocks', () => {
  const a = '起始句。', b = '这里仍然是可见的正文。', c = '最后一句。';
  const gap = '隐'.repeat(6000);
  const raw = a + gap + b + gap + c;
  assert.deepEqual(core.previewSelection(raw, a+b+c, 0, (a+b+c).length),
    {start:0, end:raw.length, differences:[[a.length,a.length+gap.length],[raw.length-c.length-gap.length,raw.length-c.length]]});
});

test('notice stays centered at one quarter of the visual viewport', () => {
  assert.equal(core.noticeTop({top:100,height:600}, 60, 12, 12), 220);
  assert.equal(core.noticeTop({top:20,height:80}, 56, 12, 12), 32);
});

test('a hidden gap in the first occurrence cannot redirect edits to the second', () => {
  for (const sep of ['', '\n\n']) {
    const part = '甲'+sep+'乙';
    const raw = '左甲'+sep+'隐藏'+sep+'乙。右'+part+'。';
    const shown = '左'+part+'。右'+part+'。';
    const first = shown.indexOf('甲'), second = shown.lastIndexOf('甲');
    assert.equal(core.locateRenderedText(raw, shown, first, first + part.length), null);
    assert.deepEqual(core.locateRenderedText(raw, shown, second, second + part.length),
      {start:raw.lastIndexOf('甲'), end:raw.length-1});
    assert.equal(core.previewSelection(raw, shown, first, first + part.length).start, 1);
  }
  assert.equal(core.locateRenderedText('甲乙', '甲乙甲乙', 2, 4), null);
});
test('moving a break in a long selection does not move hidden whitespace with it', () => {
  const prefix = '甲'.repeat(300);
  const edit = core.inlineSpacing(prefix + '\n \n乙丙丁', prefix + '\n\n乙丙丁');
  const moved = prefix + '乙丙\n丁';
  assert.equal(edit.read(moved), moved);
  assert.equal(edit.read('首' + moved + '尾'), '首' + moved + '尾');
});
