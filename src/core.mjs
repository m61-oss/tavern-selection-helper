export function runSelectionHelper(environment) {
  'use strict';
  function noticeTop(v, height, top, bottom) {
    const target = v.top + v.height / 4 - height / 2;
    return Math.max(v.top + top, Math.min(target, v.top + v.height - bottom - height));
  }
  function selectionToolbarGap(enabled) { return enabled ? 44 : 0; }
  function nativeButtonGroupVisible(containerVisible, childVisibility) {
    if (containerVisible) return true;
    if (childVisibility === null) return null;
    return childVisibility.some(Boolean);
  }
  function canMap(raw, displayed) { return raw === displayed; }
  // Each collapsed separator retains both original boundaries. Never strip
  // separators entirely: 'a b' and 'ab' must remain distinct.
  const spacing = /[ \t\r\n\u00a0\u3000]/;
  function foldSpacing(text) {
    const offsets = [0];
    let folded = '';
    for (let i = 0; i < text.length;) {
      if (spacing.test(text[i])) {
        do { i++; } while (i < text.length && spacing.test(text[i]));
        folded += ' ';
      } else {
        folded += text[i++];
      }
      offsets.push(i);
    }
    return { folded, offsets };
  }
  function locateRenderedText(source, shown, from, to) {
    if (source === shown || !spacing.test(shown.slice(from, to))) {
      return locateContext(source, shown, from, to);
    }
    const display = foldSpacing(shown), raw = foldSpacing(source);
    const left = display.offsets.indexOf(from), right = display.offsets.indexOf(to);
    // A partial run does not identify which individual spaces to modify.
    if (left < 0 || right < 0) return locateContext(source, shown, from, to);
    const span = locateContext(raw.folded, display.folded, left, right);
    if (!span) return null;
    const start = raw.offsets[span.start], end = raw.offsets[span.end];
    for (const i of [left, right - 1]) {
      if (display.folded[i] !== ' ') continue;
      const j = span.start + i - left;
      if (shown.slice(display.offsets[i], display.offsets[i + 1]) !==
          source.slice(raw.offsets[j], raw.offsets[j + 1])) return null;
    }
    return { start, end };
  }
  // Match each boundary independently. A unique anchor can extend into
  // neighboring text, but must include the selected character at that edge.
  function previewEndpoint(source, shown, left, right, first) {
    const edge = first ? left : right;
    const inside = Math.min(right - left, 64);
    const outside = Math.min(first ? left : shown.length - right, 64);
    const sizes = n => [...new Set([1, 2, 4, 8, 16, 32, n].filter(size => size <= n))];
    for (const extra of [0, ...sizes(outside)]) {
      for (const size of sizes(inside)) {
        const a = first ? edge - extra : edge - size;
        const b = first ? edge + size : edge + extra;
        const part = shown.slice(a, b);
        if (!part.trim()) continue;
        const at = source.indexOf(part);
        if (at < 0) break;
        if (source.indexOf(part, at + 1) < 0 && shown.indexOf(part) === a && shown.indexOf(part, a + 1) < 0) {
          return at + edge - a;
        }
      }
    }
    return -1;
  }
  // Compare only after both boundaries are fixed. Do not include paragraph
  // padding in a highlight, or allocate a full diff matrix for a large gap.
  function markPreviewChanges(raw, display, offset, mark) {
    let a = 0, b = raw.length, end = display.length;
    while (a < b && a < end && raw[a] === display[a]) a++;
    while (a < b && a < end && raw[b - 1] === display[end - 1]) { b--; end--; }
    function difference(i, j) {
      while (i < j && raw[i] === ' ') i++;
      while (i < j && raw[j - 1] === ' ') j--;
      if (i < j) mark(offset + i, offset + j);
    }
    if (a === b) return;
    if (a === end) return difference(a, b);
    const middle = display.slice(a, end);
    if ((b - a + 1) * (middle.length + 1) > 65536) {
      // For long insertions keep matching visible runs between gaps.
      let cursor = a;
      const gaps = [];
      for (const ch of middle) {
        const at = raw.indexOf(ch, cursor);
        if (at < 0 || at >= b) return;
        if (at > cursor) gaps.push([cursor, at]);
        cursor = at + ch.length;
      }
      for (const gap of gaps) difference(...gap);
      difference(cursor, b);
      return;
    }
    const [parts] = historyDiff(raw.slice(a, b), middle);
    for (const part of parts) {
      if (part.changed) difference(a, a + part.text.length);
      a += part.text.length;
    }
  }
  // When endpoints are unavailable, retain the previous alignment fallback.
  // This result must never authorize a write to the message.
  function previewSelection(source, shown, from, to) {
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= to || to > shown.length) return null;
    const raw = foldSpacing(source), view = foldSpacing(shown);
    const left = view.offsets.indexOf(from), right = view.offsets.indexOf(to);
    if (left < 0 || right < 0) return null;
    const differences = [];
    function mark(a, b) {
      let start = raw.offsets[a], end = raw.offsets[b];
      if (/[\uDC00-\uDFFF]/.test(source[start])) start--;
      if (/[\uDC00-\uDFFF]/.test(source[end])) end++;
      const last = differences.at(-1);
      if (last && last[1] >= start) last[1] = end;
      else differences.push([start, end]);
    }
    const start = previewEndpoint(raw.folded, view.folded, left, right, true);
    const end = previewEndpoint(raw.folded, view.folded, left, right, false);
    if (start >= 0 && end > start) {
      markPreviewChanges(raw.folded.slice(start, end), view.folded.slice(left, right), start, mark);
      return { start: raw.offsets[start], end: raw.offsets[end], differences };
    }
    const result = locateContext(raw.folded, view.folded, left, right, true, false, mark);
    if (!result) return null;
    return { start: raw.offsets[result.start], end: raw.offsets[result.end], differences };
  }
  function locateLocal(source, shown, from, to, previewOnly = false, mark) {
    function unique(text, part) {
      const at = text.indexOf(part);
      return at >= 0 && text.indexOf(part, at + 1) < 0 ? at : -1;
    }
    // Exact local context is inexpensive even when the rest of a message is long.
    for (const radius of [16, 32, 64, 128, 256]) {
      const left = Math.max(0, from - radius), right = Math.min(shown.length, to + radius);
      const part = shown.slice(left, right);
      if (part.length < 16 || unique(shown, part) !== left) continue;
      const at = unique(source, part);
      if (at < 0) continue;
      const start = at + from - left, end = start + to - from;
      try { deleteSlice(source, start, end); return { start, end }; } catch { return null; }
    }
    // Unique flanking anchors isolate a small region for fuzzy context alignment.
    // The selected characters themselves still have to match exactly.
    function anchor(leftSide) {
      for (const size of [12, 24, 48]) {
        for (let gap = 0; gap <= 256; gap++) {
          const a = leftSide ? from - gap - size : to + gap, b = a + size;
          if (a < 0 || b > shown.length) continue;
          const part = shown.slice(a, b);
          if (unique(shown, part) !== a) continue;
          const at = unique(source, part);
          if (at >= 0) return { a, b, at, end: at + size };
        }
      }
      return null;
    }
    const left = anchor(true), right = anchor(false);
    if (!left || !right || left.end > right.at) return null;
    const raw = source.slice(left.at, right.end), display = shown.slice(left.a, right.b);
    if ((raw.length + 1) * (display.length + 1) > 2000000) return null;
    const result = locateContext(raw, display, from - left.a, to - left.a, previewOnly, false,
      mark && ((start, end) => mark(left.at + start, left.at + end)));
    return result ? { start: left.at + result.start, end: left.at + result.end } : null;
  }
  function locateContext(source, shown, from, to, previewOnly = false, alignmentOnly = false, mark) {
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > shown.length || from >= to) return null;
    if (source === shown) return { start: from, end: to };
    if (!previewOnly && !alignmentOnly) {
      const selected = shown.slice(from, to), candidates = [];
      for (let at = source.indexOf(selected); at >= 0; at = source.indexOf(selected, at + 1)) candidates.push(at);
      if (!candidates.length) return null;
      // A rendered duplicate can span hidden text. A unique literal hit in
      // the source may therefore belong to a different visible occurrence.
      let visibleCount = 0;
      for (let at = shown.indexOf(selected); at >= 0; at = shown.indexOf(selected, at + 1)) {
        if (++visibleCount > candidates.length) break;
      }
      if (visibleCount > candidates.length) {
        const left = previewEndpoint(source, shown, from, to, true);
        const right = previewEndpoint(source, shown, from, to, false);
        if (left < 0 && right < 0) return null;
        const matching = candidates.filter(at => (left < 0 || at === left) &&
          (right < 0 || at + selected.length === right));
        return matching.length === 1 ? result(matching[0]) : null;
      }
      function result(at) {
        try { deleteSlice(source, at, at + selected.length); return { start: at, end: at + selected.length }; }
        catch { return null; }
      }
      if (candidates.length === 1) return result(candidates[0]);
      // Start inside the selected paragraphs; only widen when duplicates remain.
      const paragraphStart = from ? shown.lastIndexOf('\n', from - 1) + 1 : 0;
      const nextBreak = shown.indexOf('\n', to);
      const paragraphEnd = nextBreak < 0 ? shown.length : nextBreak;
      for (const [leftLimit, rightLimit] of [[paragraphStart, paragraphEnd], [0, shown.length]]) {
        const maximum = Math.max(from - leftLimit, rightLimit - to);
        for (let radius = 1; radius <= maximum; radius *= 2) {
          const size = Math.min(radius * 2 - 1, maximum);
          const left = shown.slice(Math.max(leftLimit, from - size), from);
          const right = shown.slice(to, Math.min(rightLimit, to + size));
          const matches = candidates.filter(at => source.slice(Math.max(0, at - left.length), at) === left &&
            source.slice(at + selected.length, at + selected.length + right.length) === right);
          if (matches.length === 1) return result(matches[0]);
          // Either side can identify the occurrence when the other abuts hidden markup.
          const oneSided = new Set();
          for (const side of ['left', 'right']) {
            if (!(side === 'left' ? left : right)) continue;
            const found = candidates.filter(at => side === 'left'
              ? source.slice(Math.max(0, at - left.length), at) === left
              : source.slice(at + selected.length, at + selected.length + right.length) === right);
            if (found.length === 1) oneSided.add(found[0]);
          }
          if (oneSided.size === 1) return result([...oneSided][0]);
          if (oneSided.size > 1) return null;
        }
      }
      const aligned = locateContext(source, shown, from, to, false, true);
      return aligned && source.slice(aligned.start, aligned.end) === selected ? aligned : null;
    }
    // Whole-body equality after simple outer tags avoids quadratic alignment
    // for long messages when restoring the selection in raw preview.
    const leading = source.match(/^(?:\s*<\/?[A-Za-z][\w:-]*>\s*)+/)?.[0].length || 0;
    const trailing = source.slice(leading).match(/(?:\s*<\/?[A-Za-z][\w:-]*>\s*)+\s*$/)?.[0].length || 0;
    const body = source.slice(leading, source.length - trailing);
    const shownLeading = shown.length - shown.trimStart().length;
    const shownBody = shown.trim();
    if ((leading || trailing) && body === shownBody && from >= shownLeading && to <= shownLeading + shownBody.length) {
      const start = leading + from - shownLeading, end = leading + to - shownLeading;
      try { deleteSlice(source, start, end); return { start, end }; } catch { return null; }
    }
    const n = source.length, m = shown.length, width = m + 1;
    // Bound the matrix, not the message: long messages use local context.
    if ((n + 1) * width > 2000000) return locateLocal(source, shown, from, to, previewOnly, mark);
    const replacementCost = previewOnly ? 1 : 2;
    const costs = new Uint32Array((n + 1) * width);
    for (let j = 0; j <= m; j++) costs[j] = j;
    for (let i = 1; i <= n; i++) {
      costs[i * width] = i;
      for (let j = 1; j <= m; j++) {
        const k = i * width + j;
        costs[k] = Math.min(costs[k - width] + 1, costs[k - 1] + 1,
          costs[k - width - 1] + (source[i - 1] === shown[j - 1] ? 0 : replacementCost));
      }
    }
    // Inspect every equally optimal alignment, rather than choosing one diff.
    // Each selected character must match the same source character in all paths.
    const positions = new Int32Array(to - from); positions.fill(-1);
    const visited = new Uint8Array(costs.length), stack = [n * width + m];
    visited[stack[0]] = 1;
    function push(k) { if (!visited[k]) { visited[k] = 1; stack.push(k); } }
    while (stack.length) {
      const k = stack.pop(), i = Math.floor(k / width), j = k % width;
      const selected = j > from && j <= to;
      if (i && costs[k] === costs[k - width] + 1) push(k - width);
      if (j && costs[k] === costs[k - 1] + 1) {
        if (selected) return null;
        push(k - 1);
      }
      if (i && j) {
        const equal = source[i - 1] === shown[j - 1];
        if (costs[k] === costs[k - width - 1] + (equal ? 0 : replacementCost)) {
          if (selected) {
            if (!equal && !previewOnly) return null;
            const p = j - 1 - from;
            if (positions[p] !== -1 && positions[p] !== i - 1) return null;
            positions[p] = i - 1;
          }
          push(k - width - 1);
        }
      }
    }
    const start = positions[0];
    if (start < 0 || positions.some((p, j) => previewOnly ? p < 0 || (j > 0 && p <= positions[j - 1]) : p !== start + j)) return null;
    const end = positions[positions.length - 1] + 1;
    if (previewOnly && mark) {
      let cursor = start;
      positions.forEach((at, j) => {
        for (; cursor < at; cursor++) if (!spacing.test(source[cursor])) mark(cursor, cursor + 1);
        if (source[at] !== shown[from + j] && !spacing.test(source[at])) mark(at, at + 1);
        cursor = at + 1;
      });
    }
    if (!previewOnly && source.slice(start, end) !== shown.slice(from, to)) return null;
    try { deleteSlice(source, start, end); } catch { return null; }
    return { start, end };
  }
  function deleteSlice(text, start, end) {
    const split = n => n > 0 && n < text.length && /[\uD800-\uDBFF]/.test(text[n - 1]) && /[\uDC00-\uDFFF]/.test(text[n]);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > text.length || start >= end || split(start) || split(end)) {
      throw new Error('Invalid selection');
    }
    return text.slice(0, start) + text.slice(end);
  }
  function locateFrameSelection(source, shown, from, to) {
    if (typeof source !== 'string' || typeof shown !== 'string') return null;
    const splitsSurrogate = (text, n) => n > 0 && n < text.length &&
      /[\uD800-\uDBFF]/.test(text[n - 1]) && /[\uDC00-\uDFFF]/.test(text[n]);
    if (splitsSurrogate(shown, from) || splitsSurrogate(shown, to)) return null;
    return locateContext(source, shown, from, to);
  }
  function sameSnapshot(a, b) {
    return !!a && !!b && !a.editing && !b.editing && ['chat', 'character', 'group', 'id', 'swipe', 'text', 'token'].every(k => a[k] === b[k]);
  }
  function clampPoint(x, y, width, height, viewport) {
    return {
      x: Math.max(viewport.left + 8, Math.min(x, viewport.left + viewport.width - width - 8)),
      y: Math.max(viewport.top + 8, Math.min(y, viewport.top + viewport.height - height - 8)),
    };
  }
  function toolbarObstacleEligible(item) {
    return !!item?.interactive && !item.embedded && /^(fixed|absolute|sticky)$/.test(item.position) &&
      item.visibility !== 'hidden' && Number(item.opacity) !== 0 && item.width > 0 && item.height > 0 &&
      item.width * item.height < item.viewportWidth * item.viewportHeight * .25;
  }
  function historyBounds(text, start, end) {
    let left = 0, right = text.length;
    const tokens = [...text.matchAll(/<!--[\s\S]*?-->|<\/?[a-z][\w:-]*(?:"[^"]*"|'[^']*'|[^'"<>])*>|(?:\r\n|[\r\n])(?:[^\S\r\n]*(?:\r\n|[\r\n]))*|[“‘「『]|[”’」』]|[。！？!?…]+[”’」』）)】\]》"']*|\.+[”’」』）)】\]》"']*/gi)];
    const inlineTag = /^<\/?(?:a|b|strong|em|i|u|s|span|small|mark|font|sup|sub|code)(?=[\s/>])/i;
    const blankLine = /[\r\n][^\S\r\n]*\r?\n/;
    const quoteClosers = { '“': '”', '‘': '’', '「': '」', '『': '』' };
    const quoteStack = [], quoteEnds = new Map();
    for (const { 0: token, index } of tokens) {
      if (token.startsWith('<') ? !inlineTag.test(token) : blankLine.test(token.replace(/\r\n/g, '\n'))) {
        quoteStack.length = 0;
      } else if (quoteClosers[token]) {
        quoteStack.push({ index, closer: quoteClosers[token] });
      } else {
        for (const closer of token.matchAll(/[”’」』]/g)) {
          if (quoteStack.at(-1)?.closer === closer[0]) {
            quoteEnds.set(quoteStack.pop().index, index + closer.index);
          }
        }
      }
    }
    let quotedUntil = -1;
    for (const match of tokens) {
      const token = match[0], from = match.index, to = from + token.length;
      if (quoteEnds.has(from)) quotedUntil = Math.max(quotedUntil, quoteEnds.get(from));
      if (/^[“‘「『”’」』]$/.test(token)) continue;
      let before = to, after = to;
      if (/^[<\r\n]/.test(token)) {
        if (inlineTag.test(token)) continue;
        if (/^[\r\n]/.test(token) && !blankLine.test(token.replace(/\r\n/g, '\n'))) {
          let previous = from - 1;
          while (previous >= 0 && /[^\S\r\n]/.test(text[previous])) previous--;
          if (to <= quotedUntil || /[，、；：,;:]/.test(text[previous] || '')) continue;
        }
        after = from;
      } else {
        if (to <= quotedUntil) continue;
        if (token === '.' && /[a-z0-9]/i.test(text[from - 1] || '') && /[a-z0-9]/i.test(text[to] || '')) continue;
        if (/^[。！？!?…]+[”’」』）)】\]》"']/.test(token) &&
            /^(?:[，、；：]|(?:说|问|答|喊)完|[^。！？!?\r\n<>]{0,10}(?:说|问|答|道|喊|想|笑|嘀咕|反问)[。！？!?，：])/.test(text.slice(to, to + 16))) continue;
      }
      if (before <= start) left = before;
      else if (after >= end) { right = after; break; }
    }
    if (start === end && left === start) right = start;
    return [left, right];
  }
  function historyPair(text, start, end, value) {
    const next = text.slice(0, start) + value + text.slice(end);
    const [oldLeft, oldRight] = historyBounds(text, start, end);
    const [newLeft, newRight] = historyBounds(next, start, start + value.length);
    const delta = value.length - (end - start);
    const left = Math.min(oldLeft, newLeft), right = Math.max(oldRight, newRight - delta);
    return { before: text.slice(left, right), after: next.slice(left, right + delta) };
  }
  // Keep the exact source for each visible separator. Only unchanged runs
  // inherit their original spelling; new or removed breaks follow the edit.
  function inlineSpacing(raw, shown) {
    const source = foldSpacing(raw), view = foldSpacing(shown);
    if (source.folded !== view.folded) return null;
    const gaps = new Map();
    const display = view.folded.replace(/ /g, (_, i) => {
      const visible = shown.slice(view.offsets[i], view.offsets[i + 1]);
      const separator = /[\r\n]/.test(visible) ? '\n' : ' ';
      const original = raw.slice(source.offsets[i], source.offsets[i + 1]);
      if (original !== separator) gaps.set(i, original);
      return separator;
    });
    function read(value) {
      if (value === display) return raw;
      if (!gaps.size) return value;
      const [before, after] = historyDiff(display, value);
      // A large replacement can exceed the diff budget. Restore a separator
      // only when its adjacent text still anchors it, never by ordinal alone.
      const removed = before.find(run => run.changed);
      const added = after.find(run => run.changed);
      if (removed && added && (removed.text.length + 1) * (added.text.length + 1) > 65536) {
        const separators = text => [...text.matchAll(/[ \n]/g)];
        const old = separators(display), next = separators(value);
        if (old.length === next.length && old.every((m, i) => m[0] === next[i][0])) {
          let index = 0;
          return value.replace(/[ \n]/g, (ch, at) => {
            const pos = old[index++].index;
            const left = Math.min(8, pos, at);
            const right = Math.min(8, display.length - pos - 1, value.length - at - 1);
            const anchored = (left && display.slice(pos - left, pos) === value.slice(at - left, at)) ||
              (right && display.slice(pos + 1, pos + 1 + right) === value.slice(at + 1, at + 1 + right));
            return anchored ? gaps.get(pos) ?? ch : ch;
          });
        }
      }
      let cursor = 0, part = 0;
      return after.map(run => {
        if (run.changed) return run.text;
        while (before[part].changed) cursor += before[part++].text.length;
        const offset = cursor;
        cursor += before[part++].text.length;
        return run.text.replace(/[ \n]/g, (ch, index) => gaps.get(offset + index) ?? ch);
      }).join('');
    }
    return { display, read };
  }
  function historyDiff(before, after) {
    const a = Array.from(before), b = Array.from(after);
    let head = 0, tail = 0;
    while (head < a.length && head < b.length && a[head] === b[head]) head++;
    while (head + tail < a.length && head + tail < b.length && a.at(-1 - tail) === b.at(-1 - tail)) tail++;
    const x = a.slice(head, a.length - tail), y = b.slice(head, b.length - tail);
    const oldParts = [], newParts = [];
    function addChange(parts, text) {
      if (!text) return;
      const last = parts.at(-1);
      if (last?.changed) last.text += text;
      else parts.push({ text, changed: true });
    }
    function addShared(text) {
      if (!text) return;
      const oldLast = oldParts.at(-1), newLast = newParts.at(-1);
      // A change on either side breaks the shared run on both sides.
      if (oldLast?.changed === false && newLast?.changed === false) {
        oldLast.text += text;
        newLast.text += text;
      } else {
        oldParts.push({ text, changed: false });
        newParts.push({ text, changed: false });
      }
    }
    const prefix = a.slice(0, head).join(''), suffix = a.slice(a.length - tail).join('');
    addShared(prefix);
    if (!x.length || !y.length || (x.length + 1) * (y.length + 1) > 65536) {
      addChange(oldParts, x.join(''));
      addChange(newParts, y.join(''));
    } else {
      const stride = y.length + 1, lengths = new Uint16Array((x.length + 1) * stride);
      for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) {
        const at = i * stride + j;
        lengths[at] = x[i] === y[j] ? 1 + lengths[at + stride + 1] : Math.max(lengths[at + stride], lengths[at + 1]);
      }
      let i = 0, j = 0;
      while (i < x.length || j < y.length) {
        if (i < x.length && j < y.length && x[i] === y[j]) {
          addShared(x[i++]);
          j++;
        } else if (j === y.length || i < x.length && lengths[(i + 1) * stride + j] >= lengths[i * stride + j + 1]) {
          addChange(oldParts, x[i++]);
        } else addChange(newParts, y[j++]);
      }
    }
    addShared(suffix);
    return [oldParts, newParts];
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { canMap, noticeTop, previewSelection, inlineSpacing, locateRenderedText, locateContext, locateFrameSelection, deleteSlice, sameSnapshot, clampPoint, selectionToolbarGap, nativeButtonGroupVisible, toolbarObstacleEligible, historyPair, historyDiff };
    return;
  }
  const host = window.parent;
  const doc = host.document;
  const KEY = '__tavernSelectionDeleteV1';
  if (environment.kind !== 'extension' && host[KEY]?.kind === 'extension') {
    environment.setScriptQr?.(false);
    return;
  }
  if (environment.kind === 'extension') host[KEY]?.setScriptQr?.(false);
  stopStartup.setScriptQr = environment.setScriptQr;
  host[KEY]?.();
  let startupTimer = 0, startupStopped = false, activeCleanup = null, retryDelay = 250;
  let observedBody = null;
  const mountObserver = new host.MutationObserver(() => {
    observeMount();
    activeCleanup?.repair();
  });
  function observeMount() {
    if (observedBody === doc.body) return;
    mountObserver.disconnect();
    if (doc.documentElement) mountObserver.observe(doc.documentElement, { childList: true });
    observedBody = doc.body;
    if (observedBody) mountObserver.observe(observedBody, { childList: true });
  }
  function status(phase, error = null) {
    stopStartup.status = { version: '1.5.5', phase, updatedAt: Date.now(), error: error ? String(error) : null };
  }
  function stopStartup() {
    startupStopped = true;
    status('stopped'); mountObserver.disconnect();
    host.clearTimeout(startupTimer);
    window.removeEventListener('pagehide', startupHide);
    window.removeEventListener('pageshow', resumeStartup);
    host.removeEventListener('pageshow', resumeStartup);
    host.removeEventListener('load', resumeStartup);
    doc.removeEventListener('DOMContentLoaded', resumeStartup);
    doc.removeEventListener('visibilitychange', resumeStartup);
    activeCleanup?.(); activeCleanup = null;
    if (host[KEY] === stopStartup) delete host[KEY];
  }
  function startupHide() {
    host.clearTimeout(startupTimer);
    activeCleanup?.(); activeCleanup = null;
    status('suspended');
  }
  function resumeStartup() {
    if (startupStopped || doc.visibilityState === 'hidden') return;
    retryDelay = 250; attemptStart();
  }
  function attemptStart() {
    if (startupStopped) return;
    if (activeCleanup) { activeCleanup.repair(true); return; }
    host.clearTimeout(startupTimer);
    observeMount(); status('waiting');
    const api = host.TavernHelper;
    let ready = false;
    if (doc.body && host.SillyTavern?.getContext &&
        (typeof environment.getChatMessages === 'function' || typeof api?.getChatMessages === 'function') &&
        (typeof environment.setChatMessages === 'function' || typeof api?.setChatMessages === 'function')) {
      try {
        const c = host.SillyTavern.getContext();
        ready = !!c && Array.isArray(c.chat);
      } catch { /* The host may expose getContext before its imports are ready. */ }
    }
    if (ready) {
      try {
        activeCleanup = start();
        if (activeCleanup) { status('mounted'); return; }
      }
      catch (e) { status('retrying', e); console.warn('[Selection Delete] Initialization will retry:', e); }
    }
    startupTimer = host.setTimeout(attemptStart, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 4000);
  }
  host[KEY] = stopStartup;
  stopStartup.kind = environment.kind || 'script';
  status('starting');
  window.addEventListener('pagehide', startupHide);
  window.addEventListener('pageshow', resumeStartup);
  if (host !== window) host.addEventListener('pageshow', resumeStartup);
  host.addEventListener('load', resumeStartup);
  doc.addEventListener('DOMContentLoaded', resumeStartup);
  doc.addEventListener('visibilitychange', resumeStartup);
  attemptStart();
  function start() {
  const { getChatMessages, setChatMessages, getVariables, replaceVariables } = environment;
  const helper = host.TavernHelper;
  const getMessages = typeof getChatMessages === 'function' ? getChatMessages : helper?.getChatMessages;
  const setMessages = typeof setChatMessages === 'function' ? setChatMessages : helper?.setChatMessages;
  const context = () => host.SillyTavern.getContext();
  if (!getMessages || !setMessages || !host.SillyTavern?.getContext) {
    host.toastr?.error('选字删除：当前环境缺少消息读写接口，请更新酒馆助手。');
    return;
  }
  let raw = null, picked = null, pending = null, busy = false, generating = false, frame = 0, disposed = false;
  const rawViews = new Map();
  let inlineEdit = null;
  let floatPosition = null, drag = null, suppressClick = false;
  let endpointMemory = null;
  let endpointScrollAt = 0;
  let hiddenReason = '等待选区', lastGenerationEvent = '无', updateError = null;
  const readVariables = typeof getVariables === 'function' ? getVariables : null;
  const writeVariables = typeof replaceVariables === 'function' ? replaceVariables : null;
  const settingsKey = 'selectionHelper';
  const sharedSettingsKey = 'm61SelectionHelper';
  const isSettings = value => value && typeof value === 'object' && !Array.isArray(value);
  function userSettingsContext() {
    const ctx = context();
    return isSettings(ctx.extensionSettings) && typeof ctx.saveSettingsDebounced === 'function' ? ctx : null;
  }
  // Each style supplies the same properties to both chat masks and the preview.
  const maskStyles = [{
    id: 'classic', name: '经典散焦', control: '模糊程度',
    paint: (ink, strength) => ({
      background: `color-mix(in srgb, ${ink} ${16 * strength / 65}%, transparent)`,
      'text-shadow': `0 0 ${.55 * strength / 65}em color-mix(in srgb, ${ink} ${strength === 0 ? 100 : 40}%, transparent)`,
    }),
  }, {
    id: 'frost', name: '磨砂雾条', control: '浓淡', overlay: true,
  }, {
    id: 'horizontal', name: '横向柔焦', control: '模糊程度', overlay: true,
  }, {
    id: 'blur', name: '高斯柔焦', control: '模糊程度', overlay: true,
  }, {
    id: 'faded-blur', name: '浅雾消隐', control: '雾化程度', overlay: true,
  }];
  let config;
  try {
    config = userSettingsContext()?.extensionSettings[sharedSettingsKey];
  } catch (e) { console.warn('[Selection Helper] Settings read failed', e); }
  if (!isSettings(config)) {
    try { config = readVariables?.({ type: 'script' })[settingsKey]; }
    catch (e) { console.warn('[Selection Helper] Legacy settings read failed', e); }
  }
  if (!isSettings(config)) {
    try { config = JSON.parse(host.localStorage.getItem('m61-selection-helper') || 'null'); }
    catch (e) { console.warn('[Selection Helper] Local settings read failed', e); }
  }
  config = config && typeof config === 'object' ? config : {};
  config = { deleteEnabled: config.deleteEnabled !== false, deleteConfirm: config.deleteConfirm !== false, replaceEnabled: config.replaceEnabled !== false, editEnabled: config.editEnabled !== false, persistentEye: config.persistentEye === true,
    eyePosition: Number.isFinite(config.eyePosition?.x) && Number.isFinite(config.eyePosition?.y)
      ? { x: config.eyePosition.x, y: config.eyePosition.y,
          dock: ['left', 'right'].includes(config.eyePosition.dock) ? config.eyePosition.dock : 'none' } : null,
    qrEnabled: config.qrEnabled !== false,
    iosSelectionAvoidance: config.iosSelectionAvoidance === true,
    pinEnabled: config.pinEnabled !== false, pinHintSeen: config.pinHintSeen === true,
    maskEnabled: config.maskEnabled !== false,
    maskStyle: maskStyles.some(s => s.id === config.maskStyle) ? config.maskStyle : 'classic',
    maskStrength: Number.isFinite(config.maskStrength) ? Math.round(Math.max(0, Math.min(100, config.maskStrength))) : 65,
    groups: Array.isArray(config.groups) ? config.groups.filter(g => g && typeof g.name === 'string').map(g => ({
      id: String(g.id), name: g.name, phrases: Array.isArray(g.phrases) ? g.phrases.filter(p => p && typeof p.text === 'string').map(p => ({ id: String(p.id), text: p.text })) : [],
    })) : [] };
  const defaultGroupId = 'm61-default';
  if (!config.groups.some(g => g.id === defaultGroupId)) config.groups.unshift({ id: defaultGroupId, name: '默认分组', phrases: [] });
  let activeGroup = config.groups[0]?.id, panelMode = null, editorState = null;
  const uid = () => host.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  function persistConfig() {
    const snapshot = JSON.parse(JSON.stringify(config));
    const ctx = userSettingsContext();
    if (ctx) {
      ctx.extensionSettings[sharedSettingsKey] = snapshot;
      ctx.saveSettingsDebounced();
    }
    let legacySaved = false;
    try {
      if (readVariables && writeVariables) {
        const variables = readVariables({ type: 'script' });
        writeVariables({ ...variables, [settingsKey]: snapshot }, { type: 'script' });
        legacySaved = true;
      } else {
        host.localStorage.setItem('m61-selection-helper', JSON.stringify(snapshot));
        legacySaved = true;
      }
    } catch (error) {
      console.warn('[Selection Helper] Legacy settings backup failed', error);
      if (!ctx) throw error;
    }
    if (!ctx && legacySaved) {
      console.warn('[Selection Helper] User settings API unavailable; settings remain in legacy storage.');
      host.toastr?.warning?.('当前酒馆缺少用户设置保存接口，数据仍保存在原位置，请勿删除原脚本。');
    }
  }
  try { persistConfig(); }
  catch (error) { console.error('[Selection Helper] Settings migration failed', error); host.toastr?.warning?.('选中文字助手设置迁移未成功，请保留原脚本，稍后重试。'); }
  function saveConfig() {
    try {
      persistConfig();
      schedule(); return true;
    } catch (e) { console.error('[Selection Helper] Settings save failed', e); notify('设置保存失败，请检查浏览器存储或酒馆助手状态。'); return false; }
  }
  function protectEndpoints() {
    const s = host.getSelection();
    if (!s || s.isCollapsed || s.rangeCount !== 1) { endpointMemory = null; return; }
    if (inlineEdit || pending || busy || panelMode || !host.navigator.maxTouchPoints) return;
    let r = s.getRangeAt(0);
    const previous = endpointMemory;
    const area = areaOf(r.startContainer);
    const same = (node, offset, other, at) => node === other && offset === at;
    let moving = null;
    if (previous && previous.area.isConnected && previous.startNode.isConnected && previous.endNode.isConnected) {
      const startChanged = !same(r.startContainer, r.startOffset, previous.startNode, previous.start);
      const endChanged = !same(r.endContainer, r.endOffset, previous.endNode, previous.end);
      if (startChanged !== endChanged && area === previous.area && areaOf(r.endContainer) === area) {
        moving = startChanged ? 'start' : 'end';
      } else if (startChanged && endChanged && previous.moving &&
          areaOf(previous.moving === 'start' ? r.startContainer : r.endContainer) === previous.area) {
        const fixed = doc.createRange();
        if (previous.moving === 'start') {
          fixed.setStart(r.startContainer, r.startOffset);
          fixed.setEnd(previous.endNode, previous.end);
        } else {
          fixed.setStart(previous.startNode, previous.start);
          fixed.setEnd(r.endContainer, r.endOffset);
        }
        if (!fixed.collapsed) {
          // Keep the active end and selection direction when restoring the other end.
          const backwards = same(s.focusNode, s.focusOffset, r.startContainer, r.startOffset);
          s.setBaseAndExtent(backwards ? fixed.endContainer : fixed.startContainer,
            backwards ? fixed.endOffset : fixed.startOffset,
            backwards ? fixed.startContainer : fixed.endContainer,
            backwards ? fixed.startOffset : fixed.endOffset);
          r = s.getRangeAt(0); moving = previous.moving;
        }
      } else if (startChanged && endChanged && previous.moving && Date.now() - endpointScrollAt < 1500 &&
          !previous.area.contains(r.startContainer) && !previous.area.contains(r.endContainer) &&
          r.intersectsNode(previous.area)) {
        // A cross-screen browser jump can replace both handles with page boundaries.
        s.setBaseAndExtent(previous.backwards ? previous.endNode : previous.startNode,
          previous.backwards ? previous.end : previous.start,
          previous.backwards ? previous.startNode : previous.endNode,
          previous.backwards ? previous.start : previous.end);
        r = s.getRangeAt(0); moving = previous.moving;
      } else if (!startChanged && !endChanged) moving = previous.moving;
    }
    const currentArea = areaOf(r.startContainer);
    endpointMemory = currentArea && currentArea === areaOf(r.endContainer) ? {
      area: currentArea, startNode: r.startContainer, start: r.startOffset,
      endNode: r.endContainer, end: r.endOffset, moving,
      backwards: same(s.focusNode, s.focusOffset, r.startContainer, r.startOffset),
    } : null;
  }
  const off = [], nodes = [];
  function listen(target, type, fn, options) {
    target.addEventListener(type, fn, options);
    off.push(() => target.removeEventListener(type, fn, options));
  }
  function make(tag, id, parent) {
    const el = doc.createElement(tag);
    if (id) el.id = id;
    if (parent) parent.append(el); else { doc.body.append(el); nodes.push(el); }
    return el;
  }
  const style = make('style', 'tsd-style');
  style.textContent = `
    #tsd-toolbar,#tsd-float,#tsd-confirm,#tsd-notice{box-sizing:border-box;letter-spacing:0;font-family:system-ui,sans-serif;color:var(--SmartThemeBodyColor,#eee)}
    #tsd-toolbar[hidden],#tsd-toolbar button[hidden],#tsd-float[hidden],#tsd-confirm[hidden],#tsd-notice[hidden],#tsd-panel[hidden],#tsd-panel [hidden]{display:none!important}
    #tsd-toolbar,#tsd-float{position:fixed;z-index:2147483000;background:#252525e0;background:rgb(from var(--SmartThemeBlurTintColor,#252525) r g b / .88);border:1px solid var(--SmartThemeBorderColor,#777);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);box-shadow:none;user-select:none;-webkit-user-select:none}
    #tsd-toolbar{display:flex;border-radius:6px;padding:0;gap:4px}
    #tsd-toolbar button,#tsd-float{box-sizing:border-box;min-width:0;min-height:0;margin:0;width:30px;height:30px;padding:0;display:grid;place-items:center;cursor:pointer;color:inherit;font-size:15px;line-height:1;box-shadow:none;text-shadow:none}
    #tsd-toolbar button{border:0;border-radius:4px;background:transparent;touch-action:manipulation}
    #tsd-toolbar #tsd-pin{position:relative}
    #tsd-pin i{transform:rotate(30deg)}
    #tsd-pin .tsd-pin-badge{position:absolute;right:1px;bottom:1px;font:500 10px/1 system-ui,sans-serif;transform:scale(.8);transform-origin:bottom right;color:inherit;pointer-events:none}
    #tsd-toolbar button:hover,#tsd-float:hover{background:color-mix(in srgb,currentColor 10%,transparent)}
    #tsd-toolbar button:focus-visible,#tsd-float:focus-visible,#tsd-confirm button:focus-visible{outline:2px solid currentColor;outline-offset:2px}
    #tsd-float{width:28px;height:28px;font-size:14px;border-radius:50%;touch-action:none;z-index:40}
    #tsd-float{color:var(--SmartThemeBodyColor,#eee);background:transparent;border:1px solid currentColor;border-color:color-mix(in srgb,currentColor 45%,transparent);backdrop-filter:none;-webkit-backdrop-filter:none}
    body > #tsd-float[data-dock="left"]{transform:translateX(-50%)}
    body > #tsd-float[data-dock="right"]{transform:translateX(50%)}
    body > #tsd-float[data-dock].tsd-awake{transform:none}
    @media (prefers-reduced-motion:no-preference){
      body > #tsd-float[data-dock]{transition:transform 180ms cubic-bezier(.16,1,.3,1)}
      body > #tsd-float[data-dock].tsd-settling{transition-property:left,transform}
    }
    .captured-balls-container > #tsd-float{width:var(--tsd-captured-size,28px);height:var(--tsd-captured-size,28px)}
    #tsd-delete{color:inherit}
    .tsd-raw .tsd-source-diff::selection{background-color:rgba(199,148,94,.36)!important;color:var(--SmartThemeBodyColor,currentColor)!important}
    .tsd-raw{white-space:pre-wrap!important;overflow-wrap:anywhere!important;word-break:normal;user-select:text!important;-webkit-user-select:text!important;font:inherit;line-height:inherit;min-height:1.5em}
    #chat > .mes:not(.smallSysMes) .tsd-raw{grid-column:1 / -1!important;min-width:0}
    .tsd-source-hidden{display:none!important}
    #tsd-confirm{position:fixed;z-index:2147483100;background:#0009;display:flex;align-items:center;justify-content:center;padding:12px;padding:max(12px,env(safe-area-inset-top)) max(12px,env(safe-area-inset-right)) max(12px,env(safe-area-inset-bottom)) max(12px,env(safe-area-inset-left))}
    #tsd-dialog{box-sizing:border-box;display:flex;flex-direction:column;width:420px;max-width:100%;min-width:0;max-height:100%;min-height:0;overflow:auto;background:var(--SmartThemeBlurTintColor,#252525);border:1px solid var(--SmartThemeBorderColor,#777);border-radius:8px;padding:16px;font-size:16px;line-height:1.5;overflow-wrap:anywhere}
    #tsd-dialog h3{flex:none;font-size:18px;margin:0 0 12px;color:inherit;letter-spacing:0}
    #tsd-preview{box-sizing:border-box;flex:0 1 auto;min-height:0;min-width:0;white-space:pre-wrap;overflow-wrap:anywhere;overflow:auto;margin:0 0 16px;font:inherit;user-select:text;overscroll-behavior:contain}
    #tsd-actions{flex:none;display:flex;justify-content:flex-end;gap:12px;min-width:0}
    #tsd-actions button{box-sizing:border-box;flex:0 1 auto;min-width:0;min-height:44px;margin:0;padding:8px 18px;border:1px solid var(--SmartThemeBorderColor,#777);border-radius:5px;color:inherit;background:transparent;font:inherit;cursor:pointer;overflow-wrap:anywhere}
    #tsd-actions #tsd-accept{background:#9c303b;color:white;border-color:#9c303b}
    #tsd-actions button:disabled{opacity:.5;cursor:wait}
    #tsd-notice{position:fixed;z-index:2147483200;background:var(--SmartThemeBlurTintColor,#252525);border:1px solid var(--SmartThemeBorderColor,#777);border-radius:6px;padding:10px 14px;width:max-content;min-width:0;overflow:auto;overflow-wrap:anywhere;white-space:normal;font-size:14px;line-height:1.5;pointer-events:none}
    #tsd-panel{position:fixed;z-index:2147483100;box-sizing:border-box;display:flex;align-items:center;justify-content:center;background:#0009;padding:max(12px,env(safe-area-inset-top)) max(12px,env(safe-area-inset-right)) max(12px,env(safe-area-inset-bottom)) max(12px,env(safe-area-inset-left));color:var(--SmartThemeBodyColor,#eee);font:16px/1.5 system-ui,sans-serif;letter-spacing:0}
    #tsd-panel *{box-sizing:border-box;letter-spacing:0;min-width:0}
    #tsd-panel-dialog{width:400px;max-width:100%;max-height:100%;display:flex;flex-direction:column;background:var(--SmartThemeBlurTintColor,#252525);border:1px solid var(--SmartThemeBorderColor,#777);border-radius:8px;overflow:hidden}
    #tsd-panel header{display:flex;align-items:center;gap:8px;padding:12px 16px;flex:none;border-bottom:1px solid var(--SmartThemeBorderColor,#777)}
    #tsd-panel h3{font-size:18px;line-height:1.4;margin:0;flex:1;overflow-wrap:anywhere;color:inherit}
    #tsd-panel-title-copy{display:inline}
    #tsd-panel button#tsd-panel-version{display:inline-flex;align-items:center;vertical-align:middle;margin-left:6px;padding:1px 6px;border:1px solid var(--tsd-line,var(--SmartThemeBorderColor,#777));border-radius:999px;background:transparent;color:color-mix(in srgb,currentColor 72%,transparent);font-size:10px;font-weight:500;line-height:1.4;white-space:nowrap}
    #tsd-panel-version.tsd-update-available::after{content:'\\2191';margin-left:4px;font-size:11px;line-height:1;pointer-events:none}
    #tsd-changelog section{padding:10px 0;border-bottom:1px solid var(--tsd-line,var(--SmartThemeBorderColor,#777))}
    #tsd-changelog section:last-child{border-bottom:0}
    #tsd-changelog h4{margin:0 0 6px;font-size:14px;font-weight:600}
    #tsd-changelog ul{margin:0;padding-left:20px;line-height:1.6}
    #tsd-changelog li+li{margin-top:4px}
    #tsd-update-overview{font-size:13px;line-height:1.6;overflow-wrap:anywhere}
    #tsd-release-notes-status{margin:8px 0;font-size:12px;line-height:1.5}
    #tsd-update-actions{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0}
    #tsd-update-actions button{padding:6px 12px;min-height:32px;border:1px solid var(--tsd-line,var(--SmartThemeBorderColor,#777));border-radius:6px;background:var(--tsd-veil,rgba(127,127,127,.08));color:inherit;font-size:13px;cursor:pointer}
    #tsd-update-actions button:disabled{opacity:.45;cursor:default}
    #tsd-panel button{font:inherit;color:inherit;cursor:pointer;touch-action:manipulation}
    #tsd-panel button:focus-visible,#tsd-panel input:focus-visible,#tsd-panel textarea:focus-visible{outline:2px solid currentColor;outline-offset:-2px}
    #tsd-panel button:disabled{opacity:.45;cursor:default}
    #tsd-panel button:hover:not(:disabled){background:color-mix(in srgb,currentColor 10%,transparent)}
    #tsd-panel .tsd-icon{flex:none;display:grid;place-items:center;width:40px;height:40px;padding:0;border:0;border-radius:4px;background:transparent;font-size:16px}
    #tsd-panel-scroll{overflow:auto;min-height:0;overscroll-behavior:contain;padding:0 16px 16px}
    #tsd-toggles{padding:8px 0;border-bottom:1px solid var(--SmartThemeBorderColor,#777)}
    #tsd-toggles label{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:44px;margin:0;cursor:pointer}
    #tsd-toggles input{width:20px;height:20px;flex:none;accent-color:var(--SmartThemeQuoteColor,#80bfa5)}
    #tsd-panel-tools{display:flex;align-items:center;gap:4px;padding:8px 0 0}
    #tsd-group-tabs{display:flex;gap:4px;overflow-x:auto;overscroll-behavior-x:contain;flex:1;scrollbar-width:thin}
    #tsd-group-tabs button{flex:none;max-width:220px;overflow-wrap:anywhere;min-height:40px;padding:6px 10px;border:0;border-bottom:2px solid transparent;background:transparent;border-radius:0}
    #tsd-group-tabs button[aria-selected=true]{border-bottom-color:currentColor;font-weight:600}
    #tsd-group-actions{display:flex;justify-content:flex-end;gap:4px;border-bottom:1px solid var(--SmartThemeBorderColor,#777);padding-bottom:4px}
    #tsd-phrase-list{padding-top:8px}
    .tsd-phrase-row{display:flex;align-items:center;gap:4px;border-bottom:1px solid var(--SmartThemeBorderColor,#777);padding:4px 0}
    #tsd-panel .tsd-phrase-use{flex:1;text-align:left;white-space:pre-wrap;overflow-wrap:anywhere;padding:10px 6px;min-height:44px;background:transparent;border:0;border-radius:4px}
    .tsd-phrase-text{flex:1;white-space:pre-wrap;overflow-wrap:anywhere;padding:8px 0}
    #tsd-empty{padding:24px 0;text-align:center}
    #tsd-panel.tsd-picker{display:block;width:max-content;height:auto;background:transparent;padding:0;user-select:none;-webkit-user-select:none;font-size:14px}
    #tsd-panel.tsd-picker #tsd-panel-dialog{width:304px;border-radius:6px;background:#252525e0;background:rgb(from var(--SmartThemeBlurTintColor,#252525) r g b / .88);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px)}
    #tsd-panel.tsd-picker header{position:absolute;right:3px;top:3px;padding:0;border:0}
    #tsd-panel.tsd-picker h3{display:none}
    #tsd-panel.tsd-picker .tsd-icon{width:30px;height:30px;font-size:14px}
    #tsd-panel.tsd-picker #tsd-panel-scroll{padding:0 6px 6px}
    #tsd-panel.tsd-picker #tsd-panel-tools{padding:2px 30px 0 0}
    #tsd-panel.tsd-picker #tsd-group-tabs button{min-height:32px;padding:4px 8px}
    #tsd-panel.tsd-picker #tsd-phrase-list{display:flex;flex-wrap:wrap;align-items:flex-start;gap:6px;padding-top:8px}
    #tsd-panel.tsd-picker .tsd-phrase-row{display:flex;max-width:100%;min-width:0;padding:0;border:0}
    #tsd-panel.tsd-picker .tsd-phrase-use{flex:none;max-width:100%;min-width:36px;min-height:34px;padding:5px 12px;text-align:center;border:1px solid var(--SmartThemeBorderColor,#777);border-radius:18px;background:color-mix(in srgb,currentColor 5%,transparent)}
    #tsd-panel.tsd-picker #tsd-empty{padding:10px 0}
    #tsd-editor label{display:block;margin:16px 0 6px}
    #tsd-editor input,#tsd-editor textarea{display:block;width:100%;font:inherit;color:inherit;background:transparent;border:1px solid var(--SmartThemeBorderColor,#777);border-radius:4px;padding:8px}
    #tsd-editor textarea{min-height:120px;resize:vertical;white-space:pre-wrap}
    #tsd-edit-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:16px}
    #tsd-edit-actions button{padding:8px 16px;min-height:44px;background:transparent;border:1px solid var(--SmartThemeBorderColor,#777);border-radius:4px}
    #tsd-edit-error{color:#ef9999;overflow-wrap:anywhere;margin-top:8px}
    #tsd-toolbar,#tsd-float,#tsd-confirm,#tsd-notice,#tsd-panel,#tsd-inline-actions{
      --tsd-text:var(--SmartThemeBodyColor,#eee);
      --tsd-border:color-mix(in srgb,var(--tsd-text) 12%,transparent);
      --tsd-line:color-mix(in srgb,var(--tsd-text) 8%,transparent);
      --tsd-veil:color-mix(in srgb,var(--tsd-text) 4%,transparent);
      --tsd-hover:color-mix(in srgb,var(--tsd-text) 10%,transparent);
      --tsd-active:color-mix(in srgb,var(--tsd-text) 14%,transparent);
    }
    #tsd-toolbar,#tsd-dialog,#tsd-notice,#tsd-panel-dialog,#tsd-panel.tsd-picker #tsd-panel-dialog{
      background:#252525eb;background:rgb(from var(--SmartThemeBlurTintColor,#252525) r g b / .92);
      color:var(--tsd-text);border-color:var(--tsd-border);
      backdrop-filter:blur(3px);-webkit-backdrop-filter:blur(3px);
      box-shadow:0 8px 24px #0002,inset 0 1px 0 color-mix(in srgb,var(--tsd-text) 8%,transparent);
    }
    #tsd-panel.tsd-picker #tsd-panel-dialog{
      background:#252525d6;background:rgb(from var(--SmartThemeBlurTintColor,#252525) r g b / .84);
    }
    #tsd-toolbar,#tsd-inline-actions{
      background:#25252566;background:color-mix(in srgb,var(--SmartThemeBlurTintColor,#252525) 40%,transparent);
      backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);
    }
    #tsd-toolbar button,#tsd-panel button,#tsd-actions button{transition:background-color .15s ease,color .15s ease,border-color .15s ease}
    #tsd-confirm,#tsd-panel:not(.tsd-picker){background:#0005}
    #tsd-dialog{border-radius:16px;padding:18px 20px;font-size:14px;line-height:1.55}
    #tsd-dialog h3,#tsd-panel h3{font-size:16px;font-weight:500}
    #tsd-preview{padding:12px 14px;background:var(--tsd-veil);border:1px solid var(--tsd-line);border-radius:10px}
    #tsd-actions{gap:10px}
    #tsd-actions button,#tsd-edit-actions button{border-color:var(--tsd-border);border-radius:99px;font-size:14px}
    #tsd-actions #tsd-accept,#tsd-edit-save{background:var(--tsd-active);color:var(--tsd-text);border-color:color-mix(in srgb,var(--tsd-text) 20%,transparent);font-weight:500}
    #tsd-actions button:hover:not(:disabled){background:var(--tsd-hover)}
    #tsd-actions #tsd-accept:hover:not(:disabled){background:color-mix(in srgb,var(--tsd-text) 20%,transparent)}
    #tsd-notice{border-radius:10px}
    #tsd-panel-dialog{border-radius:16px;font-size:14px}
    #tsd-panel header{padding:12px 16px;border-bottom-color:var(--tsd-line)}
    #tsd-panel .tsd-icon{border-radius:50%}
    #tsd-panel button:hover:not(:disabled){background:var(--tsd-hover)}
    #tsd-toggles{padding:4px 0 8px;border:0;margin-bottom:0}
    #tsd-toggles h4,#tsd-phrases-heading{margin:8px 0;font-size:13px;font-weight:500;color:var(--tsd-text)}
    #tsd-toggles label{position:relative;min-height:40px;padding:4px 2px;gap:12px}
    #tsd-toggles .tsd-feature-name{display:flex;align-items:center;gap:12px;min-width:0;line-height:1.5}
    #tsd-toggles .tsd-feature-name i{width:18px;flex:none;text-align:center;opacity:.75}
    #tsd-toggles label+label{border-top:1px solid var(--tsd-line)}
    #tsd-toggles input{position:absolute;right:2px;top:50%;transform:translateY(-50%);width:40px;height:24px;margin:0;opacity:0;cursor:pointer;z-index:1}
    #tsd-toggles .tsd-switch{position:relative;width:40px;height:24px;flex:none;border-radius:99px;border:1px solid color-mix(in srgb,var(--tsd-text) 24%,transparent);background:var(--tsd-hover);box-sizing:border-box;pointer-events:none}
    #tsd-toggles .tsd-switch::before{content:'';position:absolute;left:3px;top:3px;width:16px;height:16px;border-radius:50%;background:var(--tsd-text);opacity:.65}
    #tsd-toggles input:checked+.tsd-switch{background:color-mix(in srgb,var(--tsd-text) 27%,transparent);border-color:color-mix(in srgb,var(--tsd-text) 34%,transparent)}
    #tsd-toggles input:checked+.tsd-switch::before{left:19px;opacity:.94}
    #tsd-toggles input:focus-visible+.tsd-switch{outline:2px solid var(--tsd-text);outline-offset:3px}
    #tsd-mask-appearance{margin:0 0 16px;border:1px solid var(--tsd-line);border-radius:8px;background:var(--tsd-veil)}
    #tsd-mask-summary{display:flex;align-items:center;gap:10px;min-height:44px;padding:6px 12px;box-sizing:border-box;cursor:pointer;list-style:none;font-size:14px}
    #tsd-mask-summary::-webkit-details-marker{display:none}
    #tsd-mask-summary::after{content:'';width:6px;height:6px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:rotate(45deg);flex:none;opacity:.65;margin:0 3px 3px}
    #tsd-mask-appearance[open]>#tsd-mask-summary::after{transform:rotate(225deg);margin-bottom:-3px}
    #tsd-mask-summary:focus-visible{outline:2px solid var(--tsd-text);outline-offset:2px;border-radius:8px}
    #tsd-mask-summary-value{margin-left:auto;min-width:0;text-align:right;font-size:12px;opacity:.65;overflow-wrap:anywhere}
    #tsd-mask-body{padding:4px 10px 8px}
    #tsd-mask-style-row{display:flex;flex-wrap:wrap;gap:6px;padding:4px 0 6px}
    #tsd-mask-style-row button{flex:none;max-width:100%;min-height:32px;margin:0;padding:5px 12px;border:1px solid var(--tsd-border);border-radius:99px;color:var(--tsd-text);background:transparent;font:inherit;font-size:13px;line-height:1.4;overflow-wrap:anywhere;white-space:normal}
    #tsd-mask-style-row button[aria-pressed=true]{background:var(--tsd-active);border-color:color-mix(in srgb,var(--tsd-text) 40%,transparent)}
    #tsd-mask-sample{padding:10px;margin:6px 0;border:1px solid var(--tsd-line);border-radius:6px;background:var(--tsd-veil);font-size:14px;line-height:1.8;overflow-wrap:anywhere;user-select:none}
    #tsd-mask-sample-caption{display:block;font-size:12px;opacity:.7;margin-bottom:6px}
    #tsd-mask-options{display:flex;align-items:center;gap:12px;margin:0;padding:4px 2px}
    #tsd-mask-options label{flex:none;margin:0;font-size:14px;white-space:nowrap}
    #tsd-mask-strength-value{font-variant-numeric:tabular-nums;min-width:4ch;text-align:right}
    #tsd-mask-strength{appearance:none;-webkit-appearance:none;display:block;position:static;transform:none;opacity:1;flex:1;min-width:0;width:0;height:28px;margin:0;background:transparent;border:0;box-shadow:none;padding:0;cursor:pointer}
    #tsd-mask-strength::-webkit-slider-runnable-track{height:3px;border-radius:3px;background:color-mix(in srgb,var(--tsd-text) 25%,transparent)}
    #tsd-mask-strength::-webkit-slider-thumb{appearance:none;-webkit-appearance:none;width:12px;height:12px;margin-top:-4.5px;border:0;border-radius:50%;background:var(--SmartThemeQuoteColor,#80bfa5)}
    #tsd-mask-strength::-moz-range-track{height:3px;border:0;border-radius:3px;background:color-mix(in srgb,var(--tsd-text) 25%,transparent)}
    #tsd-mask-strength::-moz-range-thumb{width:12px;height:12px;border:0;border-radius:50%;background:var(--SmartThemeQuoteColor,#80bfa5)}
    #tsd-panel.tsd-picker #tsd-phrases-heading{display:none}
    #tsd-group-tabs{gap:4px}
    #tsd-group-tabs button{border:0;border-radius:99px;padding:6px 12px}
    #tsd-group-tabs button[aria-selected=true]{background:var(--tsd-active);font-weight:500}
    #tsd-group-actions{border-bottom-color:var(--tsd-line);padding-bottom:8px}
    .tsd-phrase-row{border:1px solid var(--tsd-line);border-radius:10px;background:var(--tsd-veil);padding:4px 8px;margin-bottom:6px}
    .tsd-phrase-text{padding:8px 4px}
    #tsd-panel.tsd-picker #tsd-panel-dialog{border-radius:14px}
    #tsd-panel.tsd-picker #tsd-panel-scroll{padding:4px 10px 10px}
    #tsd-panel.tsd-picker #tsd-panel-tools{padding:2px 30px 6px 0;border-bottom:1px solid var(--tsd-line)}
    #tsd-panel.tsd-picker .tsd-phrase-row{background:transparent;border-radius:0;margin:0}
    #tsd-panel.tsd-picker .tsd-phrase-use{border-color:var(--tsd-border);background:var(--tsd-veil);border-radius:99px}
    #tsd-panel.tsd-picker .tsd-phrase-use:hover{background:var(--tsd-hover);border-color:color-mix(in srgb,var(--tsd-text) 22%,transparent)}
    #tsd-editor input,#tsd-editor textarea{background:var(--tsd-veil);border-color:var(--tsd-border);border-radius:8px}
    .tsd-inline-input{display:inline;white-space:pre-wrap!important;overflow-wrap:normal!important;word-break:normal!important;outline:1.25px dashed color-mix(in srgb,var(--SmartThemeQuoteColor,var(--SmartThemeBodyColor,#80bfa5)) 70%,transparent)!important;outline-offset:2px!important;background:color-mix(in srgb,var(--SmartThemeQuoteColor,var(--SmartThemeBodyColor,#80bfa5)) 8%,transparent)!important;box-shadow:none!important;border-radius:5px;min-width:1ch;user-select:text!important;-webkit-user-select:text!important}
    .tsd-inline-input.tsd-inline-multiline{outline:none!important;background:transparent!important;box-shadow:none!important}
    #tsd-edit-origin{position:absolute;top:0;left:0;width:0;height:0;overflow:visible;pointer-events:none}
    #tsd-inline-frame{position:absolute;box-sizing:border-box;z-index:2147483000;pointer-events:none!important;background:transparent!important;border:0!important;box-shadow:none!important;overflow:visible}
    #tsd-inline-frame svg{display:block;overflow:visible;pointer-events:none!important}
    #tsd-inline-frame[hidden]{display:none!important}
    #tsd-inline-actions{position:absolute;white-space:nowrap;width:max-content;pointer-events:auto;z-index:2147483002;display:flex;gap:4px;padding:2px;border:1px solid var(--tsd-border);border-radius:6px;color:var(--SmartThemeBodyColor,#eee);font-family:system-ui,sans-serif;box-sizing:border-box;user-select:none;-webkit-user-select:none}
    #tsd-inline-actions[hidden]{display:none!important}
    #tsd-inline-actions button{display:grid;place-items:center;width:30px;height:30px;padding:0;margin:0;border:0;border-radius:4px;background:transparent;color:inherit;font-size:15px;cursor:pointer}
    #tsd-inline-actions button:hover{background:color-mix(in srgb,currentColor 10%,transparent)}
    #tsd-inline-actions button:focus-visible{outline:2px solid currentColor}
    #tsd-panel:not(.tsd-picker){padding:max(24px,env(safe-area-inset-top)) max(20px,env(safe-area-inset-right)) max(24px,env(safe-area-inset-bottom)) max(20px,env(safe-area-inset-left));-webkit-text-size-adjust:100%;text-size-adjust:100%}
    #tsd-panel:not(.tsd-picker) #tsd-panel-dialog{width:336px;font-size:12px;line-height:1.5;border-radius:12px}
    #tsd-panel:not(.tsd-picker) header{padding:8px 12px;gap:4px}
    #tsd-panel:not(.tsd-picker) h3{font-size:14px}
    #tsd-panel:not(.tsd-picker) .tsd-icon{width:32px;height:32px;font-size:14px}
    #tsd-panel:not(.tsd-picker) #tsd-panel-scroll{padding:0 12px 12px}
    #tsd-panel:not(.tsd-picker) #tsd-toggles{padding:2px 0 6px;container-type:inline-size}
    #tsd-panel:not(.tsd-picker) #tsd-panel-dialog{height:520px}
    #tsd-panel.tsd-history #tsd-panel-scroll{display:flex;flex:1;overflow:hidden;padding-bottom:0}
    #tsd-panel #tsd-history-actions{display:flex;align-items:center;gap:2px;flex:none}
    #tsd-panel.tsd-history #tsd-panel-title{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    #tsd-panel.tsd-history header .tsd-icon{margin:0;border-radius:7px}
    #tsd-panel #tsd-history-manage[aria-expanded="true"]{background:var(--tsd-active)}
    #tsd-history{display:flex;flex:1;flex-direction:column;min-height:0}
    #tsd-panel #tsd-history-entry{border-radius:7px}
    #tsd-history button{background:var(--tsd-veil);border:1px solid var(--tsd-line);border-radius:6px;margin:0;padding:5px 8px;min-height:32px;color:inherit;font:inherit;cursor:pointer}
    #tsd-history-top{flex:0 1 auto;min-height:0;max-height:68%;overflow:auto;overscroll-behavior:contain;padding-top:10px}
    #tsd-history .tsd-history-segments{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:3px;background:var(--tsd-veil);padding:3px;border:1px solid var(--tsd-line);border-radius:8px}
    #tsd-history .tsd-history-segments button{border:0;background:transparent;min-height:0;padding:6px 2px;font-size:13px;line-height:16px;white-space:nowrap}
    #tsd-history .tsd-history-setting .tsd-history-segments{padding:2px}
    #tsd-history .tsd-history-setting .tsd-history-segments button{padding:3px 8px;font-size:12px;line-height:16px}
    #tsd-history .tsd-history-segments [aria-pressed="true"]{background:var(--tsd-active);font-weight:600}
    #tsd-history-management{display:grid;gap:8px;padding:8px 0;border-bottom:1px solid var(--tsd-line)}
    #tsd-history .tsd-history-setting{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap}
    #tsd-history .tsd-history-limit-controls{display:flex;align-items:center;gap:6px}
    #tsd-history .tsd-history-limit-controls > :is(input,button){height:28px;min-height:28px;margin:0;padding-block:0;line-height:normal}
    #tsd-history .tsd-history-limit-controls > button{font-size:12px}
    #tsd-history-management #tsd-history-limit{width:60px;padding-inline:4px;border:1px solid var(--tsd-border);border-radius:6px;font-family:inherit;font-size:13px;text-align:center;appearance:textfield;box-shadow:none!important;text-shadow:none!important}
    #tsd-history-limit::-webkit-inner-spin-button,#tsd-history-limit::-webkit-outer-spin-button{appearance:none;margin:0}
    #tsd-history-count{padding:8px 0 6px;font-size:12px;opacity:.75;flex:none}
    #tsd-history-body{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;padding-bottom:12px}
    #tsd-history .tsd-history-row{padding:8px 10px;border:1px solid var(--tsd-line);border-radius:8px;background:var(--tsd-veil)}
    #tsd-history .tsd-history-row+.tsd-history-row{margin-top:7px}
    #tsd-history .tsd-history-tag{display:inline-block;margin-inline-end:7px;padding:0 5px;border:1px solid var(--tsd-line);border-radius:4px;font-size:11px;opacity:.8;vertical-align:1px;user-select:none}
    #tsd-history .tsd-history-side{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:baseline;gap:8px;margin-top:4px}
    #tsd-history .tsd-history-side+.tsd-history-side{border-top:1px solid var(--tsd-line);margin-top:6px;padding-top:6px}
    #tsd-history .tsd-history-label{font-size:11px;opacity:.75;user-select:none}
    #tsd-history .tsd-history-text{white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;font-size:13px;line-height:1.65}
    #tsd-history del,#tsd-history ins{color:inherit;border-radius:2px;box-decoration-break:clone;-webkit-box-decoration-break:clone}
    #tsd-history del{background:rgba(205,85,85,.18);text-decoration:line-through}
    #tsd-history ins{background:rgba(70,165,105,.18);text-decoration:underline;text-underline-offset:.15em}
    #tsd-history-empty{padding:20px 0;text-align:center}
    #tsd-history-more{margin-top:12px}
    #tsd-panel:not(.tsd-picker) #tsd-toggles h4,#tsd-panel:not(.tsd-picker) #tsd-phrases-heading{font-size:12px;margin:8px 0 4px}
    #tsd-panel:not(.tsd-picker) #tsd-toggles label{min-height:34px;padding:3px 0;gap:8px}
    #tsd-panel:not(.tsd-picker) .tsd-feature-name{gap:8px}
    #tsd-panel:not(.tsd-picker) .tsd-feature-name i{width:16px}
    #tsd-panel:not(.tsd-picker) #tsd-toggles input{width:34px;height:20px;right:0}
    #tsd-panel:not(.tsd-picker) .tsd-switch{width:34px;height:20px}
    #tsd-panel:not(.tsd-picker) .tsd-switch::before{width:12px;height:12px}
    #tsd-panel:not(.tsd-picker) input:checked+.tsd-switch::before{left:17px}
    #tsd-feature-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));column-gap:19px}
    #tsd-panel #tsd-toggles #tsd-feature-grid label{min-height:38px;gap:4px}
    #tsd-feature-grid label:nth-child(2),#tsd-toggles label[hidden]+label{border-top:0}
    #tsd-panel #tsd-feature-grid .tsd-feature-name{gap:6px}
    @container (max-width:277px){
      #tsd-feature-grid{column-gap:12px}
      #tsd-feature-grid label{font-size:11px}
      #tsd-panel #tsd-feature-grid .tsd-feature-name{gap:3px}
      #tsd-panel #tsd-feature-grid .tsd-feature-name i{width:12px}
      #tsd-panel #tsd-feature-grid .tsd-switch,#tsd-panel #tsd-feature-grid input{width:30px}
      #tsd-panel #tsd-feature-grid input:checked+.tsd-switch::before{left:13px}
    }
    #tsd-panel:not(.tsd-picker) #tsd-mask-summary{min-height:36px;padding:5px 10px;gap:6px;font-size:12px}
    #tsd-panel:not(.tsd-picker) #tsd-mask-summary-value{font-size:11px}
    #tsd-panel:not(.tsd-picker) #tsd-mask-style-row button{min-height:30px;padding:4px 9px;font-size:12px}
    #tsd-panel:not(.tsd-picker) #tsd-mask-sample{font-size:12px;padding:8px}
    #tsd-panel:not(.tsd-picker) #tsd-mask-options{gap:8px}
    #tsd-panel:not(.tsd-picker) #tsd-mask-options label{font-size:12px}
    #tsd-phrases-header{display:flex;align-items:center;justify-content:space-between;gap:6px;margin:8px 0 4px}
    #tsd-panel:not(.tsd-picker) #tsd-phrases-heading{margin:0}
    #tsd-panel #tsd-phrase-add{display:inline-flex;align-items:center;gap:4px;padding:2px 5px;border:0;border-radius:5px;background:transparent;white-space:nowrap}
    #tsd-panel:not(.tsd-picker) #tsd-panel-tools{padding:4px 0;border-bottom:1px solid var(--tsd-line)}
    #tsd-group-scroll{display:flex;flex:1;align-items:center;gap:4px;overflow-x:auto;overscroll-behavior-x:contain;scrollbar-width:thin}
    #tsd-group-scroll #tsd-group-tabs{flex:none;overflow:visible}
    #tsd-panel #tsd-group-scroll button{flex:none;min-height:26px;padding:2px 8px;border:1px solid var(--tsd-line);border-radius:99px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    #tsd-panel #tsd-group-add{border-style:dashed;background:transparent}
    #tsd-panel:not(.tsd-picker) #tsd-group-actions{flex:none;padding:0 0 0 3px;gap:2px;border:0;border-left:1px solid var(--tsd-line)}
    #tsd-panel:not(.tsd-picker) #tsd-group-actions .tsd-icon{width:26px;height:26px;font-size:12px;border-radius:6px}
    #tsd-panel:not(.tsd-picker) .tsd-phrase-row{padding:2px 6px;margin-bottom:4px;border-radius:8px}
    #tsd-panel:not(.tsd-picker) .tsd-phrase-text{padding:6px 2px}
    #tsd-panel:not(.tsd-picker) #tsd-changelog h4{font-size:12px}
    #tsd-panel:not(.tsd-picker) #tsd-update-overview{font-size:12px}
    #tsd-panel:not(.tsd-picker) #tsd-update-actions button{font-size:12px;padding:5px 10px}
    @media(prefers-reduced-motion:reduce){#tsd-toolbar button,#tsd-panel button,#tsd-actions button{transition:none}}
    @media(hover:hover){#tsd-float:hover{background:transparent}}
  `;
  const toolbar = make('div', 'tsd-toolbar');
  toolbar.setAttribute('role', 'toolbar'); toolbar.setAttribute('aria-label', '选中文字操作'); toolbar.hidden = true;
  function iconButton(id, title, icon, parent) {
    const button = make('button', id, parent); button.type = 'button'; button.title = title; button.setAttribute('aria-label', title);
    const i = make('i', '', button); i.className = `fa-solid ${icon}`; i.setAttribute('aria-hidden', 'true');
    return button;
  }
  const eye = iconButton('tsd-eye', '查看原文', 'fa-eye', toolbar);
  const trash = iconButton('tsd-delete', '删除选中文字', 'fa-trash-can', toolbar);
  const replace = iconButton('tsd-replace', '替换选中文字', 'fa-right-left', toolbar);
  const pencil = iconButton('tsd-inline-edit', '编辑选中文字', 'fa-pen', toolbar);
  const maskButton = iconButton('tsd-mask', '模糊打码', 'fa-smog', toolbar);
  const pin = iconButton('tsd-pin', '首尾选取', 'fa-thumbtack', toolbar);
  const pinBadge = make('span', '', pin); pinBadge.className = 'tsd-pin-badge'; pinBadge.setAttribute('aria-hidden', 'true');
  const diagnosticButton = iconButton('tsd-iframe-diagnostic', '复制 iframe 诊断信息', 'fa-bug', toolbar);
  const clearMasksButton = iconButton('tsd-clear-masks', '清除全部打码', 'fa-eraser', toolbar);
  const editOrigin = doc.createElement('span'); editOrigin.id = 'tsd-edit-origin';
  const inlineFrame = make('span', 'tsd-inline-frame', editOrigin); inlineFrame.hidden = true; inlineFrame.setAttribute('aria-hidden', 'true');
  const inlineActions = make('span', 'tsd-inline-actions', editOrigin); inlineActions.hidden = true;
  const inlineSave = iconButton('tsd-inline-save', '保存修改', 'fa-check', inlineActions);
  const inlineCancel = iconButton('tsd-inline-cancel', '取消修改', 'fa-xmark', inlineActions);
  const floating = iconButton('tsd-float', '当前为原文，恢复正常显示（可拖动）', 'fa-eye-slash', null); floating.hidden = true;
  floating.classList.add('tsd-floating-ball');
  function floatingManagedExternally() { return floating.isConnected && floating.parentNode !== doc.body; }
  const overlay = make('div', 'tsd-confirm'); overlay.hidden = true;
  const dialog = make('div', 'tsd-dialog', overlay); dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true'); dialog.setAttribute('aria-labelledby', 'tsd-heading');
  const heading = make('h3', 'tsd-heading', dialog); heading.textContent = '删除这段文字？';
  const preview = make('div', 'tsd-preview', dialog);
  const actions = make('div', 'tsd-actions', dialog);
  const cancel = make('button', 'tsd-cancel', actions); cancel.type = 'button'; cancel.textContent = '取消';
  const accept = make('button', 'tsd-accept', actions); accept.type = 'button'; accept.textContent = '删除';
  const notice = make('div', 'tsd-notice'); notice.setAttribute('role', 'status'); notice.hidden = true;
  const panel = make('div', 'tsd-panel'); panel.hidden = true;
  const panelDialog = make('div', 'tsd-panel-dialog', panel);
  panelDialog.setAttribute('role', 'dialog'); panelDialog.setAttribute('aria-modal', 'true'); panelDialog.setAttribute('aria-labelledby', 'tsd-panel-title');
  const panelHeader = make('header', '', panelDialog);
  const panelBack = iconButton('tsd-panel-back', '返回设置', 'fa-arrow-left', panelHeader); panelBack.className = 'tsd-icon'; panelBack.hidden = true;
  const panelTitle = make('h3', 'tsd-panel-title', panelHeader);
  const panelTitleCopy = make('span', 'tsd-panel-title-copy', panelTitle);
  const panelVersion = make('button', 'tsd-panel-version', panelTitle);
  panelVersion.type = 'button'; panelVersion.title = '查看更新公告'; panelVersion.setAttribute('aria-label', '查看更新公告');
  panelVersion.textContent = `v${stopStartup.status.version}`;
  const historyActions = make('div', 'tsd-history-actions', panelHeader); historyActions.hidden = true;
  const exportHistory = iconButton('tsd-history-export', '导出当前页', 'fa-download', historyActions);
  exportHistory.className = 'tsd-icon';
  const clearHistory = iconButton('tsd-history-clear', '清空当前页', 'fa-trash-can', historyActions);
  clearHistory.className = 'tsd-icon';
  const historyManage = iconButton('tsd-history-manage', '修改记录设置', 'fa-gear', historyActions);
  historyManage.className = 'tsd-icon';
  historyManage.setAttribute('aria-controls', 'tsd-history-management');
  historyManage.setAttribute('aria-expanded', 'false');
  const historyEntry = iconButton('tsd-history-entry', '修改记录', 'fa-clock', panelHeader);
  historyEntry.className = 'tsd-icon';
  historyEntry.firstElementChild.classList.replace('fa-solid', 'fa-regular');
  const panelClose = iconButton('tsd-panel-close', '关闭', 'fa-xmark', panelHeader); panelClose.className = 'tsd-icon';
  const panelScroll = make('div', 'tsd-panel-scroll', panelDialog);
  const toggles = make('div', 'tsd-toggles', panelScroll);
  make('h4', '', toggles).textContent = '功能开关';
  const featureGrid = make('div', 'tsd-feature-grid', toggles);
  function featureToggle(id, title, checked, icon, parent = featureGrid) {
    const label = make('label', '', parent);
    const name = make('span', '', label); name.className = 'tsd-feature-name';
    const glyph = make('i', '', name); glyph.className = `fa-solid ${icon}`; glyph.setAttribute('aria-hidden', 'true');
    make('span', '', name).textContent = title;
    const input = make('input', id, label); input.type = 'checkbox'; input.setAttribute('role', 'switch'); input.checked = checked;
    const track = make('span', '', label); track.className = 'tsd-switch'; track.setAttribute('aria-hidden', 'true');
    return input;
  }
  const deleteToggle = featureToggle('tsd-enable-delete', '删除', config.deleteEnabled, 'fa-trash-can');
  const replaceToggle = featureToggle('tsd-enable-replace', '替换', config.replaceEnabled, 'fa-right-left');
  const inlineEditToggle = featureToggle('tsd-enable-edit', '编辑', config.editEnabled, 'fa-pen');
  const pinToggle = featureToggle('tsd-enable-pin', '首尾选取', config.pinEnabled, 'fa-thumbtack');
  const maskToggle = featureToggle('tsd-enable-mask', '打码', config.maskEnabled, 'fa-smog');
  const persistentEyeToggle = featureToggle('tsd-persistent-eye', '小眼睛常驻', config.persistentEye, 'fa-eye');
  persistentEyeToggle.parentElement.title = '小眼睛悬浮球常驻';
  make('h4', '', toggles).textContent = '辅助设置';
  const deleteConfirmToggle = featureToggle('tsd-delete-confirm', '删除前确认', config.deleteConfirm, 'fa-circle-check', toggles);
  const iosAvoidanceToggle = featureToggle('tsd-ios-selection-avoidance', '选区工具栏留空', config.iosSelectionAvoidance, 'fa-arrows-up-down', toggles);
  const qrToggle = featureToggle('tsd-qr-enabled', 'QR 入口', config.qrEnabled, 'fa-bolt', toggles);
  const maskAppearance = make('details', 'tsd-mask-appearance', panelScroll);
  const maskSummary = make('summary', 'tsd-mask-summary', maskAppearance);
  make('span', '', maskSummary).textContent = '模糊样式';
  const maskSummaryValue = make('span', 'tsd-mask-summary-value', maskSummary);
  const maskBody = make('div', 'tsd-mask-body', maskAppearance);
  const maskStyleRow = make('div', 'tsd-mask-style-row', maskBody);
  maskStyleRow.setAttribute('role', 'group'); maskStyleRow.setAttribute('aria-label', '打码样式');
  for (const entry of maskStyles) {
    const button = make('button', '', maskStyleRow); button.type = 'button'; button.dataset.style = entry.id; button.textContent = entry.name;
    listen(button, 'click', () => {
      config.maskStyle = entry.id;
      for (const span of masks.keys()) applyMaskStrength(span);
      renderMaskStyleControls(); renderMaskPreview(); saveConfig();
    });
  }
  const maskOptions = make('div', 'tsd-mask-options', maskBody);
  const maskSample = make('div', 'tsd-mask-sample', maskBody);
  make('span', 'tsd-mask-sample-caption', maskSample).textContent = '效果预览';
  maskSample.append(doc.createTextNode('窗外的雨渐渐停了，她合上手里的书，'));
  const maskSampleText = make('span', '', maskSample); maskSampleText.className = 'tsd-mask-preview';
  maskSampleText.textContent = '抬头望向透过云层的微光。远处传来轻轻的脚步声，一句尚未说出口的话，';
  maskSample.append(doc.createTextNode('藏在这段安静的时光里。'));
  const maskLabel = make('label', '', maskOptions); maskLabel.htmlFor = 'tsd-mask-strength';
  maskLabel.textContent = '浓淡';
  const maskStrength = make('input', 'tsd-mask-strength', maskOptions);
  maskStrength.type = 'range'; maskStrength.min = '0'; maskStrength.max = '100'; maskStrength.step = '1';
  const maskStrengthValue = make('output', 'tsd-mask-strength-value', maskOptions); maskStrengthValue.htmlFor = 'tsd-mask-strength';
  const phrasesHeader = make('div', 'tsd-phrases-header', panelScroll);
  make('h4', 'tsd-phrases-heading', phrasesHeader).textContent = '快捷语';
  const phraseAdd = iconButton('tsd-phrase-add', '添加词条', 'fa-plus', phrasesHeader);
  phraseAdd.append('添加词条');
  const panelTools = make('div', 'tsd-panel-tools', panelScroll);
  const groupScroll = make('div', 'tsd-group-scroll', panelTools);
  const tabs = make('div', 'tsd-group-tabs', groupScroll); tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', '快捷语分组');
  const groupAdd = make('button', 'tsd-group-add', groupScroll);
  groupAdd.type = 'button'; groupAdd.textContent = '+ 分组'; groupAdd.setAttribute('aria-label', '添加分组');
  const groupActions = make('div', 'tsd-group-actions', panelTools);
  const groupEdit = iconButton('tsd-group-edit', '重命名分组', 'fa-pen', groupActions); groupEdit.className = 'tsd-icon';
  const groupDelete = iconButton('tsd-group-delete', '删除分组', 'fa-trash-can', groupActions); groupDelete.className = 'tsd-icon';
  const phraseList = make('div', 'tsd-phrase-list', panelScroll);
  const empty = make('div', 'tsd-empty', panelScroll);
  const editor = make('form', 'tsd-editor', panelScroll); editor.hidden = true;
  const editNameLabel = make('label', '', editor); editNameLabel.textContent = '分组名称'; editNameLabel.htmlFor = 'tsd-edit-name';
  const editName = make('input', 'tsd-edit-name', editor); editName.maxLength = 80;
  const editTextLabel = make('label', '', editor); editTextLabel.textContent = '快捷语内容'; editTextLabel.htmlFor = 'tsd-edit-text';
  const editText = make('textarea', 'tsd-edit-text', editor);
  const editError = make('div', 'tsd-edit-error', editor); editError.setAttribute('role', 'alert');
  const editActions = make('div', 'tsd-edit-actions', editor);
  const editCancel = make('button', 'tsd-edit-cancel', editActions); editCancel.type = 'button'; editCancel.textContent = '取消';
  const editSave = make('button', 'tsd-edit-save', editActions); editSave.type = 'submit'; editSave.textContent = '保存';
  const currentGroup = () => config.groups.find(g => g.id === activeGroup);
  function renderMaskStyleControls() {
    const entry = maskStyles.find(s => s.id === config.maskStyle) || maskStyles[0];
    maskLabel.textContent = entry.control;
    maskStrength.setAttribute('aria-valuetext', `${entry.control} ${config.maskStrength}%`);
    maskSummaryValue.textContent = `${entry.name} · ${config.maskStrength}%`;
    for (const button of maskStyleRow.children) button.setAttribute('aria-pressed', String(button.dataset.style === entry.id));
  }
  listen(maskAppearance, 'toggle', () => { if (!panel.hidden) layoutOverlays(); renderMaskLayers(); });
  const settingsContent = doc.createElement('div'); settingsContent.id = 'tsd-settings-content';
  settingsContent.append(...panelScroll.childNodes); panelScroll.append(settingsContent);
  const historyView = make('div', 'tsd-history', panelScroll);
  historyView.hidden = true;
  const historyTop = make('div', 'tsd-history-top', historyView);
  const historyFilters = make('div', 'tsd-history-filters', historyTop);
  historyFilters.className = 'tsd-history-segments';
  historyFilters.setAttribute('role', 'group');
  historyFilters.setAttribute('aria-label', '操作类型');
  const historyManagement = make('div', 'tsd-history-management', historyTop);
  historyManagement.hidden = true;
  const historyModesRow = make('div', '', historyManagement); historyModesRow.className = 'tsd-history-setting';
  make('span', '', historyModesRow).textContent = '对比视图';
  const historyModes = make('div', '', historyModesRow); historyModes.className = 'tsd-history-segments';
  historyModes.setAttribute('role', 'group'); historyModes.setAttribute('aria-label', '对比视图');
  const historyLimitRow = make('div', '', historyManagement); historyLimitRow.className = 'tsd-history-setting';
  const historyLimitLabel = make('label', '', historyLimitRow);
  historyLimitLabel.textContent = '保留上限'; historyLimitLabel.htmlFor = 'tsd-history-limit';
  const historyLimitControls = make('div', '', historyLimitRow); historyLimitControls.className = 'tsd-history-limit-controls';
  const historyLimitInput = make('input', 'tsd-history-limit', historyLimitControls);
  historyLimitInput.type = 'number'; historyLimitInput.min = '0'; historyLimitInput.step = '1';
  historyLimitInput.title = '设为 0 可关闭记录';
  historyLimitInput.style.setProperty('background', 'var(--tsd-hover)', 'important');
  historyLimitInput.style.setProperty('color', 'var(--tsd-text)', 'important');
  historyLimitInput.style.setProperty('-webkit-text-fill-color', 'var(--tsd-text)', 'important');
  const saveHistoryLimit = make('button', '', historyLimitControls);
  saveHistoryLimit.type = 'button'; saveHistoryLimit.textContent = '保存';
  const historyCount = make('div', 'tsd-history-count', historyView);
  historyCount.setAttribute('role', 'status');
  const historyBody = make('div', 'tsd-history-body', historyView);
  const historyList = make('div', 'tsd-history-list', historyBody);
  const historyEmpty = make('div', 'tsd-history-empty', historyBody);
  const historyMore = make('button', 'tsd-history-more', historyBody);
  historyMore.type = 'button'; historyMore.textContent = '加载更多';
  const historyKey = 'm61-selection-helper:history';
  const defaultHistoryLimit = 0;
  const historyKinds = { all: '全部', edit: '编辑', delete: '删除', replace: '替换' };
  const historyFilterButtons = new Map();
  const historyModeButtons = new Map();
  let historyMode = 'inline';
  let showingHistory = false, historyFilter = 'all', displayedHistoryCount = 0, visibleHistory = [];
  let historyState = { limit: defaultHistoryLimit, records: [] };

  function readHistory() {
    const saved = JSON.parse(host.localStorage.getItem(historyKey));
    const limit = Number.isSafeInteger(saved?.limit) && saved.limit >= 0 ? saved.limit : defaultHistoryLimit;
    const records = Array.isArray(saved?.records) ? saved.records.filter(record => record &&
      ['edit', 'delete', 'replace'].includes(record.kind) && typeof record.before === 'string' && typeof record.after === 'string') : [];
    return { limit, records };
  }
  function writeHistory(limit, records) {
    const next = { limit, records: limit > 0 ? records.slice(-limit) : records };
    host.localStorage.setItem(historyKey, JSON.stringify(next));
    historyState = next;
  }
  function recordHistory(p, next, kind) {
    if (p.text === next) return;
    try {
      const { limit, records } = readHistory();
      if (limit === 0) return;
      const value = next.slice(p.start, next.length - (p.text.length - p.end));
      writeHistory(limit, [...records, { ...historyPair(p.text, p.start, p.end, value), kind }]);
    } catch (error) {
      console.warn('[Selection Helper] History write failed', error);
      notify('消息已保存，但写入修改记录失败。');
    }
  }
  function refreshHistory() {
    try { historyState = readHistory(); }
    catch (error) { console.warn('[Selection Helper] History read failed', error); }
  }
  function appendHistoryRows() {
    const batch = visibleHistory.slice(displayedHistoryCount, displayedHistoryCount + 30);
    for (const { before, after, kind } of batch) {
      const row = make('article', '', historyList); row.className = 'tsd-history-row';
      const inline = historyMode === 'inline';
      if (inline) row.classList.add('tsd-history-text');
      const badge = make('span', '', row); badge.className = 'tsd-history-tag'; badge.textContent = historyKinds[kind];
      const [oldParts, newParts] = historyDiff(before, after);
      if (inline) {
        // Both sides share the same unchanged runs. Write each shared run once.
        let oldIndex = 0, newIndex = 0;
        while (oldIndex < oldParts.length || newIndex < newParts.length) {
          if (oldParts[oldIndex]?.changed) make('del', '', row).textContent = oldParts[oldIndex++].text;
          if (newParts[newIndex]?.changed) make('ins', '', row).textContent = newParts[newIndex++].text;
          if (oldParts[oldIndex]) row.append(doc.createTextNode(oldParts[oldIndex++].text));
          if (newParts[newIndex]) newIndex++;
        }
        continue;
      }
      for (const [parts, label, tag] of [[oldParts, '前', 'del'], [newParts, '后', 'ins']]) {
        const column = make('div', '', row); column.className = 'tsd-history-side';
        const heading = make('div', '', column); heading.className = 'tsd-history-label'; heading.textContent = label;
        const text = make('div', '', column); text.className = 'tsd-history-text';
        if (!parts.length) text.textContent = '（空）';
        for (const part of parts) {
          if (part.changed) make(tag, '', text).textContent = part.text;
          else text.append(doc.createTextNode(part.text));
        }
      }
    }
    displayedHistoryCount += batch.length;
    historyMore.hidden = displayedHistoryCount >= visibleHistory.length;
  }
  function matchesHistoryFilter(record) {
    return historyFilter === 'all' || record.kind === historyFilter;
  }
  function renderHistory() {
    historyList.replaceChildren(); displayedHistoryCount = 0;
    visibleHistory = historyState.records.filter(matchesHistoryFilter).reverse();
    for (const [kind, button] of historyFilterButtons) button.setAttribute('aria-pressed', String(historyFilter === kind));
    for (const [mode, button] of historyModeButtons) button.setAttribute('aria-pressed', String(historyMode === mode));
    const retention = historyState.limit === 0 ? '记录已关闭' : `保留最近${historyState.limit}条记录`;
    historyCount.textContent = `${visibleHistory.length}条 · ${retention}`;
    historyEmpty.hidden = visibleHistory.length > 0;
    historyEmpty.textContent = historyFilter === 'all' ? '暂无修改记录' : '没有符合筛选的记录';
    clearHistory.disabled = exportHistory.disabled = !visibleHistory.length;
    appendHistoryRows();
  }
  for (const [kind, label] of Object.entries(historyKinds)) {
    const button = make('button', '', historyFilters);
    button.type = 'button'; button.textContent = label;
    historyFilterButtons.set(kind, button);
    listen(button, 'click', () => { historyFilter = kind; renderHistory(); historyBody.scrollTop = 0; });
  }
  for (const [mode, label] of [['inline', '行内'], ['split', '上下']]) {
    const button = make('button', '', historyModes);
    button.type = 'button'; button.textContent = label;
    historyModeButtons.set(mode, button);
    listen(button, 'click', () => { historyMode = mode; renderHistory(); historyBody.scrollTop = 0; });
  }
  listen(historyMore, 'click', appendHistoryRows);
  listen(historyManage, 'click', () => {
    historyManagement.hidden = !historyManagement.hidden;
    historyManage.setAttribute('aria-expanded', String(!historyManagement.hidden));
    if (!historyManagement.hidden) historyLimitInput.value = String(historyState.limit);
  });
  listen(saveHistoryLimit, 'click', () => {
    const limit = historyLimitInput.valueAsNumber;
    if (!Number.isSafeInteger(limit) || limit < 0) { notify('请输入 0 或正整数。'); historyLimitInput.focus(); return; }
    try {
      const { records } = readHistory();
      if (limit > 0 && records.length > limit && !host.confirm(`将只保留最新的 ${limit} 条记录，确定保存？`)) return;
      writeHistory(limit, records);
      renderHistory();
    } catch (error) { console.warn('[Selection Helper] History limit failed', error); notify('保存记录上限失败。'); }
  });
  listen(clearHistory, 'click', () => {
    try {
      const { limit, records } = readHistory();
      const remaining = records.filter(record => !matchesHistoryFilter(record));
      const count = records.length - remaining.length;
      if (!count || !host.confirm(`确定清空${historyKinds[historyFilter]}页的${count}条记录？`)) return;
      writeHistory(limit, remaining);
      renderHistory();
    }
    catch (error) { console.warn('[Selection Helper] History clear failed', error); notify('清空修改记录失败。'); }
  });
  listen(exportHistory, 'click', () => {
    if (!visibleHistory.length) return;
    const rows = visibleHistory.map(({ before, after }) => ({ before, after }));
    const url = host.URL.createObjectURL(new host.Blob([JSON.stringify(rows, null, 2)], { type: 'application/json' }));
    const link = doc.createElement('a'); link.href = url; link.download = `修改记录-${historyKinds[historyFilter]}.json`;
    doc.body.append(link); link.click(); link.remove();
    host.setTimeout(() => host.URL.revokeObjectURL(url), 30000);
  });
  const changelog = make('div', 'tsd-changelog', panelScroll); changelog.hidden = true;
  const updateOverview = make('section', 'tsd-update-overview', changelog);
  make('div', '', updateOverview).textContent = `当前版本：v${stopStartup.status.version}`;
  const latestLabel = make('div', 'tsd-update-latest', updateOverview); latestLabel.textContent = '最新版本：尚未检查';
  const updateStatus = make('p', 'tsd-update-status', updateOverview); updateStatus.setAttribute('role', 'status');
  const updateActions = make('div', 'tsd-update-actions', updateOverview);
  const checkUpdate = make('button', 'tsd-update-check', updateActions); checkUpdate.type = 'button'; checkUpdate.textContent = '检查更新';
  const installUpdate = make('button', 'tsd-update-install', updateActions); installUpdate.type = 'button'; installUpdate.textContent = '手动更新'; installUpdate.disabled = true;
  if (environment.updater) installUpdate.textContent = '更新扩展';
  const updateTarget = (environment.kind === 'extension' ? null : window.__m61SelectionLoaderTarget) || (stopStartup.status.version.includes('-dev.') ? 'dev' : 'main');
  let updateCandidate = null, updateBusy = false, updateCheckedAt = 0;
  async function updateRequest(url, json = false) {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await (json ? response.json() : response.text());
    } finally { clearTimeout(timer); }
  }
  async function findUpdate() {
    if (environment.updater) return environment.updater.check(true);
    const repository = 'm61-oss/tavern-selection-helper';
    const commit = await updateRequest(`https://api.github.com/repos/${repository}/commits/${encodeURIComponent(updateTarget)}?ts=${Date.now()}`, true);
    if (!/^[a-f0-9]{40}$/.test(commit.sha)) throw new Error('提交编号无效');
    let lastError;
    for (const base of [`https://cdn.jsdelivr.net/gh/${repository}@${commit.sha}`, `https://raw.githubusercontent.com/${repository}/${commit.sha}`, `https://fastly.jsdelivr.net/gh/${repository}@${commit.sha}`]) {
      try {
        const source = await updateRequest(`${base}/selection-helper.js`);
        const version = source.match(/^\/\* 选中文字助手 v([\w.+-]+) \| by M61/)?.[1];
        if (!version) throw new Error('下载内容不是有效脚本');
        return { version, source, sha: commit.sha };
      } catch (error) { lastError = error; }
    }
    throw lastError;
  }
  function setUpdateBusy(value) {
    updateBusy = value; checkUpdate.disabled = value;
    const nativeState = environment.updater?.state;
    installUpdate.disabled = value || (nativeState ? !nativeState.available || nativeState.updated : !updateCandidate || updateCandidate.version === stopStartup.status.version);
    checkUpdate.disabled = value || !!nativeState?.updated;
    const available = nativeState ? nativeState.available : !!updateCandidate && updateCandidate.version !== stopStartup.status.version;
    panelVersion.classList.toggle('tsd-update-available', available);
    panelVersion.title = nativeState?.updated ? '更新完成，刷新页面后生效' : available ? '有新版本，点击查看更新日志' : '查看更新日志与检查更新';
    panelVersion.setAttribute('aria-label', `版本 ${stopStartup.status.version}，${panelVersion.title}`);
  }
  async function checkUpdates(force = false) {
    if (disposed || updateBusy || (!force && Date.now() - updateCheckedAt < 30 * 60 * 1000)) return;
    setUpdateBusy(true); updateStatus.textContent = '正在检查更新…';
    latestLabel.textContent = '最新版本：检查中';
    try {
      const candidate = await findUpdate();
      if (disposed) return;
      updateCandidate = candidate; updateCheckedAt = Date.now();
      const notes = candidate.source.match(/\/\* RELEASE_NOTES_START \*\/\s*const releases = (\[[\s\S]*?\]);\s*\/\* RELEASE_NOTES_END \*\//)?.[1];
      try {
        const parsed = notes && JSON.parse(notes);
        if (!Array.isArray(parsed) || !parsed.length || !parsed.every(row => Array.isArray(row) && row.length === 2 && typeof row[0] === 'string' && Array.isArray(row[1]) && row[1].every(note => typeof note === 'string'))) throw new Error('公告格式无效');
        renderReleaseNotes(parsed);
      } catch {
        releaseNotesStatus.textContent = '未能获取该版本公告，以下保留当前版本公告。';
        releaseNotesStatus.hidden = false;
        renderReleaseNotes(releases, false);
      }
      latestLabel.textContent = updateCandidate.version ? `最新版本：v${updateCandidate.version}` : '最新版本：暂未获取版本号';
      updateStatus.textContent = environment.updater ?
        (updateCandidate.updated ? '更新完成，刷新页面后生效。' : updateCandidate.available ? '发现可用更新，点击更新扩展即可下载，刷新页面后生效。' : '当前扩展已是最新版本。') :
        updateCandidate.version === stopStartup.status.version ? '当前已是所选目标版本。' : '发现可用版本，点击手动更新即可应用。';
    } catch (error) {
      latestLabel.textContent = '最新版本：无法获取';
      updateStatus.textContent = `检查失败：${error.message || error}。当前脚本仍可使用，请稍后重试。`;
    } finally { if (!disposed) setUpdateBusy(false); }
  }
  listen(checkUpdate, 'click', () => { void checkUpdates(true); });
  listen(installUpdate, 'click', async () => {
    if (environment.updater) {
      if (updateBusy || !environment.updater.state.available || environment.updater.state.updated) return;
      setUpdateBusy(true); updateStatus.textContent = '正在下载扩展更新…';
      try {
        await environment.updater.update();
        if (!disposed) updateStatus.textContent = '更新完成，刷新页面后生效。';
      } catch (error) {
        if (!disposed) updateStatus.textContent = `更新失败：${error.message || error}。当前版本仍可使用，可以重试。`;
      } finally { if (!disposed) setUpdateBusy(false); }
      return;
    }
    if (updateBusy || !updateCandidate) return;
    setUpdateBusy(true); updateStatus.textContent = '正在应用更新…';
    const candidate = updateCandidate;
    const url = URL.createObjectURL(new Blob([candidate.source], { type: 'text/javascript' }));
    try {
      await import(url);
      try { localStorage.setItem(`m61-selection-loader:m61-oss/tavern-selection-helper:${updateTarget}`, JSON.stringify({ ...candidate, version: updateTarget })); } catch {}
      host.toastr?.success?.(`选中文字助手已更新至 v${candidate.version}，已立即生效，无需刷新页面或开关脚本。`);
    } catch (error) {
      updateStatus.textContent = `应用失败：${error.message || error}。请重新启用脚本恢复。`;
    } finally { URL.revokeObjectURL(url); setUpdateBusy(false); }
  });
  /* RELEASE_NOTES_START */
  const releases = [
    ["v1.5.5", [
      "常驻小眼睛拖到屏幕左右边缘附近松手后会自动贴边，平时露出一半。拖回中间可自由放置，重新打开后记住位置。"
    ]],
    ["v1.5.4", [
      "魔法棒菜单中的选中文字助手改用带双向箭头的 T 字图标。"
    ]],
    ["v1.5.3", [
      "新增魔法棒菜单入口，点击「选中文字助手」即可打开设置。",
      "新增「辅助设置 → QR 入口」开关，默认开启。关闭后仍可通过魔法棒打开设置。"
    ]],
    ["v1.5.2", [
      "功能开关改为双列排列，删除前确认和选区工具栏留空移入辅助设置。",
      "关闭删除或打码时，自动隐藏对应的删除前确认或模糊样式，重新开启时保留原设置。"
    ]],
    ["v1.5.1", [
      "首尾选取图钉与其他工具栏图标同尺寸居中显示，缩小右下角的「头」「尾」角标。"
    ]],
    ["v1.5.0", [
      "新增「首尾选取」，默认开启，可在功能开关中关闭。选中文字点图钉「头」，滚动到同一楼层另一处，选中文字点「尾」，即可连成完整选区。",
      "支持向上或向下选取，首尾两段都会保留。点击开头的高亮区域可取消标记。"
    ]],
    ["v1.4.20", [
      "切回正文时，如果选区首行已经滚出屏幕，会优先对齐仍可见的末行。",
      "修复重复文字中夹有隐藏内容时，可能误改另一处相同文字的问题。",
      "修复长选区中移动换行时，旧段落的多余空白跟着移动的问题。"
    ]],
    ["v1.4.19", [
      "切换原文时尽量保持选区首行在屏幕上的位置。取消选区后点小眼睛切回，也会跟随当前阅读位置。"
    ]],
    ["v1.4.18", [
      "提示框固定在可见屏幕上方四分之一处，水平居中，不再随选区或按钮移动。"
    ]],
    ["v1.4.17", [
      "提示框移至屏幕上方约四分之一处，自动避让选中文字和操作按钮。"
    ]],
    ["v1.4.16", [
      "原文差异改用柔和的半透明暖色，移除下划线。高亮跟随选区，取消选择后自动消失。"
    ]],
    ["v1.4.15", [
      "切换原文时先定位选区首尾，中间隐藏的文字一并选中并标橙，不再依赖特定标签或注释格式。"
    ]],
    ["v1.4.14", [
      "修复跨段选中隐藏字数注释时，切到原文后选框消失的问题。选区内的注释会整条标橙。"
    ]],
    ["v1.4.13", [
      "删除、替换或编辑时若无法准确定位，自动打开原文，保留可确定的选区并用橙色标出差异。",
      "自动切换只供核对，不会直接修改消息。位置不唯一时请重新选择。"
    ]],
    ["v1.4.12", [
      "修复正常模式跨段落编辑时，选区前后的文字被挤到独立行的问题。",
      "编辑时隐藏原文多余的空白，保存时自动保留未改动的段落间隔。"
    ]],
    ["v1.4.11", [
      "优化跨段落选区定位，换行、空格和制表符数量不同也能删除、替换或编辑。",
      "原位编辑保留选区内的原始空白，主动合并段落时一起移除段落间隔。"
    ]],
    ["v1.4.10", [
      "修复修改记录行内对比的高亮错位，例如段末新增的句号被显示在下一段末尾。",
      "在上下对比的「前」和「后」之间添加淡分割线。"
    ]],
    ["v1.4.9", [
      "修改记录支持按当前筛选清空，确认时显示筛选页和记录条数。"
    ]],
    ["v1.4.8", [
      "修复扩展版和酒馆助手脚本版无法在安装更新前预览新版公告的问题。"
    ]],
    ["v1.4.7", [
      "修改记录的保留上限默认为 0。设为正数后开始记录，设回 0 后仍可查看和导出已有记录。",
      "改善修改记录在段内换行和多句对白中的上下文截取。"
    ]],
    ["v1.4.6", [
      "修改记录默认保留最近100条，摘要显示当前筛选的条数和保留上限。"
    ]],
    ["v1.4.5", [
      "修改记录入口改用描边时钟，主标题简化为「选中文字助手」。"
    ]],
    ["v1.4.4", [
      "调整快捷语管理布局和启用开关样式，将修改记录入口移到标题栏。"
    ]],
    ["v1.4.3", [
      "缩小修改记录的筛选、对比视图控件和保留上限数字。"
    ]],
    ["v1.4.2", [
      "对齐修改记录的上限输入框和保存按钮，将清空全部移到标题栏。"
    ]],
    ["v1.4.1", [
      "调整修改记录界面，与设置共用面板尺寸，窄屏工具按钮保持同一行。",
      "支持行内和上下对比，并改善保留上限输入框在酒馆美化下的可读性。"
    ]],
    ["v1.4.0", [
      "新增修改记录，可对照并高亮编辑、删除和替换前后的文本，按操作类型筛选并导出当前页 JSON。",
      "修改记录保存在当前浏览器，可自定义保留条数，超出后自动淘汰最早的记录。"
    ]],
    ["v1.3.8", [
      "修复使用 display: contents 美化时，原生消息按钮可见却导致选区工具栏被误隐藏的问题。"
    ]],
    ["v1.3.7", [
      "修复部分美化下点击小眼睛查看原文时，原文区域被压成窄条的问题。"
    ]],
    ["v1.3.6", [
      "修复原位编辑时使用左右方向键会触发酒馆翻页的问题。"
    ]],
    ["v1.3.5", [
      "选区只显示打码按钮时，可复制 iframe 诊断信息，协助定位消息楼层追溯失败的位置。"
    ]],
    ["v1.3.4", [
      "工具栏会跟随酒馆最新楼层的原生按钮组，在生成期间隐藏，并在生成结束后恢复。"
    ]],
    ["v1.3.3", [
      "新增 iframe 内文本选区操作，支持删除、替换、原文查看和原位编辑。",
      "收窄悬浮栏避让范围，减少工具栏被推离选区的情况。",
      "修复设置面板被美化样式覆盖后背景透明、聊天内容透出的问题。"
    ]],
    ["v1.3.2", [
      "修复执行斜杠命令后，选区工具栏可能不再出现的问题。",
      "新增选区工具栏留空开关，开启后在选区与工具栏之间增加间距，方便避开系统选字菜单；所有设备均可使用，默认关闭。"
    ]],
    ["v1.3.1", [
      "修复脚本修改开场白后，保存角色资料时可能恢复旧开场白的问题。"
    ]],
  [
    "v1.2.0-dev.2",
    [
      "以手机 100% 浏览器缩放为基准，缩小设置与更新公告面板的宽度、字号、开关及间距；保留选区和快捷替换悬浮栏原样。"
    ]
  ],
  [
    "v1.2.0-dev.1",
    [
      "新增打码及样式预览、更新管理和设置持久保存，开发版本统一调整为 1.2.0-dev.x。",
      "移除公告面板中重复的更新目标和公告说明文字。"
    ]
  ],
  [
    "v1.1.24-dev.30",
    [
      "收紧更新公告面板的高度、条目间距和说明留白，历史公告保持内部滚动。"
    ]
  ],
  [
    "v1.1.24-dev.29",
    [
      "预览改为同一段文字中部分打码、部分保持原样，方便对比。",
      "收窄设置面板并缩短开关行高、样式间距及预览留白。"
    ]
  ],
  [
    "v1.1.24-dev.28",
    [
      "清除全部打码后自动收起工具栏，清除按钮改用橡皮擦图标。",
      "加长打码预览文字，方便观察换行效果。"
    ]
  ],
  [
    "v1.1.24-dev.27",
    [
      "打开更新公告时立即重新检查，避免沿用半小时内的旧检查结果。",
      "公告标明目标分支及版本，无需先安装新版。"
    ]
  ],
  [
    "v1.1.24-dev.26",
    [
      "修复手动滚动或输入后定位保护一直放开的问题，补充收起键盘仅产生滚动事件时的位置保护。"
    ]
  ],
  [
    "v1.1.24-dev.25",
    [
      "设置、分组和快捷语自动迁移到酒馆用户设置；删除并重新导入兼容新版后仍可恢复。",
      "保留并同步当前脚本变量，兼容旧版读取。"
    ]
  ],
  [
    "v1.1.24-dev.24",
    [
      "有缓存时直接启动旧版，后台检查更新，由用户手动应用新版。",
      "检查更新后显示目标版本的最新公告，无需先安装更新。"
    ]
  ],
  [
    "v1.1.24-dev.23",
    [
      "简化更新成功提示：更新立即生效，无需刷新页面或开关脚本。"
    ]
  ],
  [
    "v1.1.24-dev.22",
    [
      "补齐自动检查更新和版本胶囊的向上箭头提示；有可用版本但尚未更新时保留提示。",
      "成功检查后半小时内复用结果，手动检查可立即重查；检查失败保留已发现的更新提示。"
    ]
  ],
  [
    "v1.1.24-dev.21",
    [
      "修复自动挂载修复将设置正文移出面板的问题，恢复功能开关、打码设置和快捷语。",
      "更新页补齐当前版本、最新版本、检查更新和手动更新；网络失败时可重试。"
    ]
  ],
  [
    "v1.1.24-dev.20",
    [
      "点击设置标题旁的版本号可查看更新公告，支持返回设置。"
    ]
  ],
  [
    "v1.1.24-dev.19",
    [
      "设置标题旁增加当前实际运行版本号胶囊。"
    ]
  ],
  [
    "v1.1.24-dev.18",
    [
      "修复编辑时先收起输入法造成的定位跳动，保持编辑状态及最近手动滚动的位置。"
    ]
  ],
  [
    "v1.1.24-dev.17",
    [
      "链接加载器增加有限重试、备用下载地址和成功代码缓存。",
      "下载失败时尝试当前版本上次成功的缓存；旧入口可替换原脚本中的加载代码，保留设置及快捷语。"
    ]
  ],
  [
    "v1.1.24-dev.11 ～ dev.16",
    [
      "新增并调整打码样式，按行合并效果；修复滚动漂移及遮挡问题。",
      "调整磨砂雾条的浓淡、多色效果、厚度和左右留白，移除液态细条。"
    ]
  ],
  [
    "v1.1.24-dev.1 ～ dev.10",
    [
      "新增临时打码、打码开关、样式选择和实时预览；样式区域默认折叠。",
      "增加删除确认开关，优化手机编辑时的定位、键盘处理及底部留白。"
    ]
  ],
  [
    "v1.1.23",
    [
      "补充手机跨屏长选保护，减少选区突然扩大的情况。"
    ]
  ],
  [
    "v1.1.22",
    [
      "优先匹配选中文字，重复时再扩大上下文；跨段落选区仍要求原文连续一致。",
      "优化多行编辑轮廓，✓ 和 × 放在编辑框下方。"
    ]
  ],
  [
    "v1.1.21",
    [
      "增加选中文字原位编辑及独立开关，优化手机输入法定位。"
    ]
  ],
  [
    "v1.1.20",
    [
      "原文模式下删除或替换后保持原文显示，方便连续修改。"
    ]
  ]
];
  /* RELEASE_NOTES_END */
  const releaseNotesStatus = make('p', 'tsd-release-notes-status', changelog); releaseNotesStatus.hidden = true;
  const releaseNotesList = make('div', 'tsd-release-notes-list', changelog);
  function renderReleaseNotes(entries, remote = true) {
    releaseNotesList.replaceChildren();
    if (remote) { releaseNotesStatus.textContent = ''; releaseNotesStatus.hidden = true; }
    for (const [version, notes] of entries) {
      const section = make('section', '', releaseNotesList);
      make('h4', '', section).textContent = version;
      const list = make('ul', '', section);
      for (const note of notes) make('li', '', list).textContent = note;
    }
  }
  renderReleaseNotes(releases, false);
  let showingChangelog = false, settingsScrollTop = 0;
  listen(historyEntry, 'click', () => {
    settingsScrollTop = panelScroll.scrollTop;
    showingHistory = true; historyFilter = 'all';
    historyManagement.hidden = true; historyManage.setAttribute('aria-expanded', 'false');
    refreshHistory(); renderPanel();
    historyBody.scrollTop = historyTop.scrollTop = 0;
    panelScroll.scrollTop = 0; panelBack.focus({ preventScroll: true });
  });
  listen(panelVersion, 'click', () => {
    settingsScrollTop = panelScroll.scrollTop; showingChangelog = true; renderPanel();
    panelScroll.scrollTop = 0; panelBack.focus({ preventScroll: true });
    void checkUpdates(true);
  });
  listen(panelBack, 'click', () => {
    const backFromHistory = showingHistory;
    showingHistory = showingChangelog = false; renderPanel(); panelScroll.scrollTop = settingsScrollTop;
    (backFromHistory ? historyEntry : panelVersion).focus({ preventScroll: true });
  });
  function renderPanel() {
    const managing = panelMode === 'settings';
    historyEntry.hidden = !managing || !!editorState || showingChangelog || showingHistory;
    settingsContent.hidden = showingChangelog || showingHistory;
    changelog.hidden = !showingChangelog; historyView.hidden = !showingHistory;
    historyActions.hidden = !showingHistory;
    panelBack.hidden = !showingChangelog && !showingHistory;
    panel.classList.toggle('tsd-history', showingHistory);
    if (showingHistory) {
      panelTitleCopy.textContent = '修改记录'; panelVersion.hidden = true; renderHistory(); layoutOverlays(); return;
    }
    if (showingChangelog) {
      panelTitleCopy.textContent = '更新公告'; panelVersion.hidden = true; layoutOverlays(); return;
    }
    panelTitleCopy.textContent = editorState ? (editorState.kind === 'group' ? '编辑分组' : '编辑快捷语') : managing ? '选中文字助手' : '替换为';
    panelVersion.hidden = !managing || !!editorState;
    toggles.hidden = !managing || !!editorState;
    deleteConfirmToggle.parentElement.hidden = !config.deleteEnabled;
    maskOptions.hidden = !managing || !!editorState || !config.maskEnabled;
    maskAppearance.hidden = maskOptions.hidden;
    renderMaskStyleControls();
    renderMaskPreview();
    maskToggle.checked = config.maskEnabled;
    maskStrength.value = String(config.maskStrength); maskStrengthValue.textContent = `${config.maskStrength}%`;
    maskStrength.setAttribute('aria-valuetext', `${maskLabel.textContent} ${config.maskStrength}%`);
    panelTools.hidden = groupActions.hidden = phraseList.hidden = !!editorState;
    editor.hidden = !editorState;
    phrasesHeader.hidden = !managing || !!editorState;
    if (managing && tabs.parentNode !== groupScroll) groupScroll.prepend(tabs);
    if (!managing && tabs.parentNode !== panelTools) panelTools.prepend(tabs);
    groupScroll.hidden = !managing;
    groupAdd.hidden = !managing;
    if (!currentGroup()) activeGroup = config.groups[0]?.id;
    const group = currentGroup();
    groupEdit.disabled = groupDelete.disabled = phraseAdd.disabled = !group;
    groupDelete.disabled = !group || group.id === defaultGroupId;
    groupActions.hidden = !managing || !!editorState;
    const groupScrollLeft = groupScroll.scrollLeft;
    tabs.replaceChildren(); phraseList.replaceChildren();
    for (const g of config.groups) {
      const tab = make('button', '', tabs); tab.type = 'button'; tab.textContent = g.name;
      tab.setAttribute('role', 'tab'); tab.setAttribute('aria-selected', String(g.id === activeGroup));
      if (managing) tab.title = g.name;
      tab.onclick = () => { activeGroup = g.id; renderPanel(); };
    }
    if (managing && !editorState) {
      groupScroll.scrollLeft = groupScrollLeft;
      const selectedTab = tabs.querySelector('[aria-selected="true"]');
      if (selectedTab) {
        const tabBounds = selectedTab.getBoundingClientRect();
        const scrollBounds = groupScroll.getBoundingClientRect();
        groupScroll.scrollLeft += Math.max(0, tabBounds.right - scrollBounds.right) + Math.min(0, tabBounds.left - scrollBounds.left);
      }
    }
    for (const phrase of group?.phrases || []) {
      const row = make('div', '', phraseList); row.className = 'tsd-phrase-row';
      if (managing) {
        const label = make('span', '', row); label.className = 'tsd-phrase-text'; label.textContent = phrase.text;
        const edit = iconButton('', '编辑快捷语', 'fa-pen', row); edit.className = 'tsd-icon'; edit.onclick = () => openEditor('phrase', phrase);
        const remove = iconButton('', '删除快捷语', 'fa-trash-can', row); remove.className = 'tsd-icon';
        remove.onclick = () => { if (!host.confirm('删除这条快捷语？')) return; group.phrases = group.phrases.filter(p => p.id !== phrase.id); saveConfig(); renderPanel(); };
      } else {
        const use = make('button', '', row); use.type = 'button'; use.className = 'tsd-phrase-use'; use.textContent = phrase.text;
        use.onclick = () => commitReplacement(phrase.text);
      }
    }
    empty.hidden = !!editorState || !!group?.phrases.length;
    empty.textContent = !config.groups.length ? '暂无分组' : '暂无快捷语';
    deleteToggle.checked = config.deleteEnabled; replaceToggle.checked = config.replaceEnabled;
    deleteConfirmToggle.checked = config.deleteConfirm;
    inlineEditToggle.checked = config.editEnabled;
    pinToggle.checked = config.pinEnabled;
    persistentEyeToggle.checked = config.persistentEye;
    qrToggle.checked = config.qrEnabled;
    iosAvoidanceToggle.checked = config.iosSelectionAvoidance;
    layoutOverlays();
  }
  function openPanel(mode) {
    if (mode === 'settings') void checkUpdates();
    showingHistory = showingChangelog = false;
    maskAppearance.open = false;
    panelMode = mode; editorState = null; panel.hidden = false; toolbar.hidden = floating.hidden = true;
    panel.classList.toggle('tsd-picker', mode === 'replace');
    if (mode === 'settings') {
      panelDialog.style.setProperty('background-color', 'rgb(from var(--SmartThemeBlurTintColor, #252525) r g b / 1)', 'important');
    } else {
      panelDialog.style.removeProperty('background-color');
    }
    panelDialog.setAttribute('aria-modal', String(mode === 'settings'));
    renderPanel();
    if (mode === 'settings') panelClose.focus({ preventScroll: true });
    schedule();
  }
  function closePanel() {
    if (busy) return;
    panel.hidden = true; panelMode = null; editorState = null; pending = null;
    panelDialog.style.removeProperty('background-color');
    schedule();
  }
  function openEditor(kind, item = null) {
    editorState = { kind, id: item?.id, group: activeGroup };
    editNameLabel.hidden = editName.hidden = kind !== 'group';
    editTextLabel.hidden = editText.hidden = kind !== 'phrase';
    editName.value = kind === 'group' ? item?.name || '' : '';
    editText.value = kind === 'phrase' ? item?.text || '' : '';
    editError.textContent = ''; renderPanel();
    (kind === 'group' ? editName : editText).focus({ preventScroll: true });
  }
  listen(deleteToggle, 'change', () => { config.deleteEnabled = deleteToggle.checked; saveConfig(); renderPanel(); });
  listen(deleteConfirmToggle, 'change', () => { config.deleteConfirm = deleteConfirmToggle.checked; saveConfig(); });
  listen(pinToggle, 'change', () => {
    config.pinEnabled = pinToggle.checked;
    if (!config.pinEnabled) cancelPin();
    saveConfig(); schedule();
  });
  listen(maskToggle, 'change', () => {
    config.maskEnabled = maskToggle.checked;
    if (!config.maskEnabled) removeMasks();
    saveConfig(); renderPanel();
  });
  listen(maskStrength, 'input', () => {
    config.maskStrength = Number(maskStrength.value);
    maskStrengthValue.textContent = `${config.maskStrength}%`;
    maskStrength.setAttribute('aria-valuetext', `${maskLabel.textContent} ${config.maskStrength}%`);
    renderMaskStyleControls();
    for (const span of masks.keys()) applyMaskStrength(span);
    renderMaskPreview();
    saveConfig();
  });
  listen(replaceToggle, 'change', () => { config.replaceEnabled = replaceToggle.checked; saveConfig(); });
  listen(inlineEditToggle, 'change', () => { config.editEnabled = inlineEditToggle.checked; saveConfig(); schedule(); });
  listen(persistentEyeToggle, 'change', () => {
    config.persistentEye = persistentEyeToggle.checked;
    if (!config.persistentEye) {
      delete floating.dataset.dock;
      restoreRaw(undefined, true);
    }
    saveConfig();
  });
  listen(iosAvoidanceToggle, 'change', () => { config.iosSelectionAvoidance = iosAvoidanceToggle.checked; saveConfig(); schedule(); });
  listen(groupAdd, 'click', () => openEditor('group'));
  listen(groupEdit, 'click', () => openEditor('group', currentGroup()));
  listen(groupDelete, 'click', () => {
    if (!currentGroup() || activeGroup === defaultGroupId) return;
    if (!host.confirm('删除这个分组及其中所有快捷语？')) return;
    config.groups = config.groups.filter(g => g.id !== activeGroup); saveConfig(); renderPanel();
  });
  listen(phraseAdd, 'click', () => openEditor('phrase'));
  listen(editCancel, 'click', () => { editorState = null; renderPanel(); panelClose.focus({ preventScroll: true }); });
  listen(editor, 'submit', e => {
    e.preventDefault();
    if (!editorState) return;
    const { kind, id, group: groupId } = editorState;
    const value = kind === 'group' ? editName.value.trim() : editText.value;
    if (!value.trim()) { editError.textContent = kind === 'group' ? '请输入分组名称。' : '请输入快捷语内容。'; return; }
    if (kind === 'group') {
      const group = config.groups.find(g => g.id === id);
      if (group) group.name = value;
      else { const group = { id: uid(), name: value, phrases: [] }; config.groups.push(group); activeGroup = group.id; }
    } else {
      const group = config.groups.find(g => g.id === groupId);
      if (!group) { editError.textContent = '分组已不存在。'; return; }
      const phrase = group.phrases.find(p => p.id === id);
      if (phrase) phrase.text = value; else group.phrases.push({ id: uid(), text: value });
    }
    if (!saveConfig()) return;
    editorState = null; renderPanel(); panelClose.focus({ preventScroll: true });
  });
  listen(panelClose, 'click', closePanel);
  listen(panel, 'click', e => { if (e.target === panel) closePanel(); });
  for (const type of ['pointerdown', 'mousedown']) listen(panel, type, e => {
    if (panelMode === 'replace' && e.target.closest('button')) e.preventDefault();
  });
  listen(doc, 'pointerdown', e => {
    if (panelMode === 'replace' && !panel.contains(e.target) && !toolbar.contains(e.target)) closePanel();
  }, true);
  function openSettings() {
    if (busy || disposed) return;
    pending = null;
    openPanel('settings');
  }
  const wand = doc.createElement('div');
  wand.id = 'm61-selection-helper-wand';
  wand.className = 'list-group-item flex-container flexGap5 interactable';
  wand.setAttribute('role', 'button');
  wand.tabIndex = 0;
  wand.innerHTML = '<span class="extensionsMenuExtensionButton fa-solid fa-text-width" aria-hidden="true"></span><span>选中文字助手</span>';
  function mountWand() {
    const menu = doc.getElementById('extensions_menu') || doc.getElementById('extensionsMenu');
    if (menu && wand.parentNode !== menu) menu.prepend(wand);
  }
  const wandObserver = new host.MutationObserver(mountWand);
  wandObserver.observe(doc.documentElement, { childList: true, subtree: true });
  mountWand();
  off.push(() => { wandObserver.disconnect(); wand.remove(); });
  listen(wand, 'click', () => {
    const menu = wand.parentElement;
    if (host.jQuery) host.jQuery(menu).stop(true, true).hide();
    else menu.style.display = 'none';
    openSettings();
  });
  listen(wand, 'keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); wand.click(); }
  });

  let unregisterQr;
  function syncQr(enabled) {
    try {
      if (!enabled) {
        unregisterQr?.();
        unregisterQr = null;
      }
      if (environment.setScriptQr?.(enabled) === false) return false;
      if (enabled && !unregisterQr) unregisterQr = environment.registerSettings?.(openSettings);
      return true;
    } catch (error) {
      console.warn('[Selection Helper] QR registration failed', error);
      return false;
    }
  }
  syncQr(config.qrEnabled);
  off.push(() => unregisterQr?.());
  listen(qrToggle, 'change', () => {
    const previous = config.qrEnabled;
    if (!syncQr(qrToggle.checked)) {
      qrToggle.checked = previous;
      syncQr(previous);
      notify('无法更新 QR 入口，请检查酒馆助手版本。');
      return;
    }
    config.qrEnabled = qrToggle.checked;
    if (!saveConfig()) {
      config.qrEnabled = qrToggle.checked = previous;
      syncQr(previous);
    }
  });
  async function commitReplacement(value) {
    const p = pending;
    if (!p || busy || !config.replaceEnabled) return;
    if (blocked() || !sameSnapshot(p, snapshot(p.id))) { closePanel(); notify('消息或聊天已变化，已取消替换，请重新选择。'); return; }
    const sourceArea = p.frameSelection ? doc.querySelector(`.mes[mesid="${p.id}"] .mes_text`) : p.area;
    const located = sourceArea?.isConnected && frameCaptureCurrent(p) && locateCaptured(p);
    if (p.range.toString() !== p.selected || !located || located.start !== p.start || located.end !== p.end) {
      closePanel(); notify('显示内容已变化，请重新选择，或点眼睛查看原文。'); return;
    }
    busy = true;
    panel.querySelectorAll('button').forEach(button => { button.disabled = true; });
    try {
      deleteSlice(p.text, p.start, p.end);
      const next = p.text.slice(0, p.start) + value + p.text.slice(p.end);
      await saveEditedMessage(p, next, 'replace');
    } catch (e) { console.error('[Selection Helper]', e); notify('替换或保存失败，请核对消息后再试。'); }
    finally { busy = false; panel.querySelectorAll('button').forEach(button => { button.disabled = false; }); closePanel(); }
  }
  let noticeTimer;
  function notify(text) { notice.textContent = text; notice.hidden = false; layoutOverlays(); host.clearTimeout(noticeTimer); noticeTimer = host.setTimeout(() => { notice.hidden = true; }, 6000); }
  function viewport() {
    const v = host.visualViewport;
    return { left: v?.offsetLeft || 0, top: v?.offsetTop || 0, width: v?.width || host.innerWidth, height: v?.height || host.innerHeight };
  }
  function position(el, point) { el.style.left = `${point.x}px`; el.style.top = `${point.y}px`; }
  function buildRoundedPolygonPath(points, maxRadius = 5) {
    const clean = [];
    for (const p of points) {
      const prev = clean.at(-1);
      if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 0.5) clean.push(p);
    }
    const m = clean.length;
    if (m < 3) return '';
    let d = '';
    for (let i = 0; i < m; i++) {
      const prev = clean[(i - 1 + m) % m], curr = clean[i], next = clean[(i + 1) % m];
      const v1x = curr[0] - prev[0], v1y = curr[1] - prev[1];
      const v2x = next[0] - curr[0], v2y = next[1] - curr[1];
      const len1 = Math.hypot(v1x, v1y), len2 = Math.hypot(v2x, v2y);
      const r = Math.min(maxRadius, len1 / 2.2, len2 / 2.2);
      if (r < 0.5) {
        d += `${i === 0 ? 'M' : ' L'}${curr[0].toFixed(1)},${curr[1].toFixed(1)}`;
        continue;
      }
      const startX = curr[0] - (v1x / len1) * r, startY = curr[1] - (v1y / len1) * r;
      const endX = curr[0] + (v2x / len2) * r, endY = curr[1] + (v2y / len2) * r;
      d += `${i === 0 ? 'M' : ' L'}${startX.toFixed(1)},${startY.toFixed(1)} Q${curr[0].toFixed(1)},${curr[1].toFixed(1)} ${endX.toFixed(1)},${endY.toFixed(1)}`;
    }
    return d + ' Z';
  }
  let editPosition = null;
  function releaseEditPosition() {
    const pos = editPosition;
    if (!pos) return;
    editPosition = null;
    pos.events.abort(); host.clearTimeout(pos.timer); host.clearTimeout(pos.settleTimer);
    for (const { parent, property, value, priority } of pos.styles) {
      if (value) parent.style.setProperty(property, value, priority); else parent.style.removeProperty(property);
    }
    if (pos.keyboardChanged) {
      try { pos.keyboard.overlaysContent = pos.keyboardOriginal; } catch (error) { console.warn('[Selection Helper] Keyboard restore failed', error); }
    }
  }
  function beginEditPosition(p) {
    releaseEditPosition();
    const rects = p.range.getClientRects(); let line = rects[rects.length - 1];
    if (p.frameSelection && line) line = hostRect(line, p.owner);
    const row = p.frameSelection ? doc.querySelector(`.mes[mesid="${p.id}"]`) : p.area.closest('.mes');
    if (!line || !row) return;
    const chat = p.frameSelection ? doc.querySelector('#chat') || doc.scrollingElement : p.area.closest('#chat') || doc.scrollingElement;
    const styles = [];
    const remember = (parent, property) => styles.push({ parent, property, value: parent.style.getPropertyValue(property), priority: parent.style.getPropertyPriority(property) });
    for (let parent = p.frameSelection ? row : p.area; parent; parent = parent.parentElement) {
      if (parent !== doc.scrollingElement && !/(auto|scroll)/.test(host.getComputedStyle(parent).overflowY)) continue;
      for (const property of ['overflow-anchor', 'scroll-behavior']) {
        remember(parent, property);
        parent.style.setProperty(property, property === 'overflow-anchor' ? 'none' : 'auto', 'important');
      }
    }
    remember(chat, 'padding-bottom');
    const pos = editPosition = {
      chat, row, id: p.id, contextId: p.chat, styles, events: new host.AbortController(),
      target: line.bottom - viewport().top, inRow: line.bottom - row.getBoundingClientRect().top,
      basePadding: parseFloat(host.getComputedStyle(chat).paddingBottom) || 0,
      keyboard: host.navigator.virtualKeyboard, aligning: false, closing: false, free: false
    };
    if (pos.keyboard && host === host.top) {
      try {
        pos.keyboardOriginal = pos.keyboard.overlaysContent;
        if (!pos.keyboardOriginal) {
          pos.keyboard.overlaysContent = true;
          pos.keyboardChanged = pos.keyboard.overlaysContent === true;
        }
      } catch (error) { console.warn('[Selection Helper] Keyboard overlay unavailable', error); }
    }
    const opts = { passive: true, signal: pos.events.signal };
    const geometry = () => {
      const v = viewport(), key = pos.keyboard?.boundingRect;
      return `${v.top},${v.height},${v.width},${key?.top || 0},${key?.height || 0}`;
    };
    pos.geometry = geometry();
    const rememberTarget = () => {
      if (inlineEdit) {
        const rect = inlineEdit.frameSelection
          ? hostRect(inlineEdit.input.getBoundingClientRect(), inlineEdit.p.owner)
          : inlineEdit.input.getBoundingClientRect();
        pos.target = rect.bottom - viewport().top;
      }
    };
    const settle = () => {
      host.clearTimeout(pos.settleTimer);
      pos.settleTimer = host.setTimeout(() => {
        if (editPosition !== pos || pos.closing) return;
        rememberTarget(); pos.free = false; pos.userScrollPending = false;
      }, 180);
    };
    const free = event => {
      if (pos.closing) releaseEditPosition();
      else {
        rememberTarget(); pos.free = true;
        pos.userScrollPending = event.type === 'touchmove' || event.type === 'wheel';
        settle();
      }
    };
    chat.addEventListener('touchmove', free, opts);
    chat.addEventListener('wheel', free, opts);
    chat.addEventListener('beforeinput', free, opts);
    pos.align = () => {
      if (editPosition !== pos || pos.aligning) return;
      if ((context().getCurrentChatId?.() ?? context().chatId) !== pos.contextId) { releaseEditPosition(); return; }
      pos.aligning = true;
      try {
        const v = viewport();
        const chatBottom = chat === doc.scrollingElement ? host.innerHeight : chat.getBoundingClientRect().bottom;
        const key = pos.keyboard?.boundingRect;
        const edge = Math.min(v.top + v.height, chatBottom, key?.height ? key.top : Infinity);
        const inset = Math.max(0, chatBottom - edge);
        if (inset !== pos.inset) {
          pos.inset = inset;
          chat.style.setProperty('padding-bottom', `${pos.basePadding + inset}px`, 'important');
        }
        if (!pos.closing && pos.free) return;
        let bottom;
        if (pos.closing) {
          if (!pos.row.isConnected) pos.row = chat.querySelector(`.mes[mesid="${pos.id}"]`) || pos.row;
          if (!pos.row.isConnected) return;
          bottom = pos.row.getBoundingClientRect().top + pos.inRow;
        } else {
          if (!inlineEdit) return;
          const inputRect = inlineEdit.frameSelection
            ? hostRect(inlineEdit.input.getBoundingClientRect(), inlineEdit.p.owner)
            : inlineEdit.input.getBoundingClientRect();
          bottom = inputRect.bottom;
          const limit = Math.max(16, edge - v.top - inlineActions.getBoundingClientRect().height - 16);
          const chatTop = chat === doc.scrollingElement ? v.top : chat.getBoundingClientRect().top;
          const minimum = Math.max(0, chatTop - v.top) + inputRect.height + 16;
          pos.target = Math.max(Math.min(minimum, limit), Math.min(pos.target, limit));
        }
        let delta = bottom - v.top - pos.target;
        // Recompute the anchor after each nested scroll container moves.
        for (let parent = pos.row.parentElement; parent; parent = parent.parentElement) {
          if (parent !== doc.scrollingElement && !/(auto|scroll)/.test(host.getComputedStyle(parent).overflowY)) continue;
          const old = parent.scrollTop;
          parent.scrollTop += delta;
          delta -= parent.scrollTop - old;
          if (Math.abs(delta) < 1) break;
        }
      } finally { pos.aligning = false; }
    };
    pos.changed = () => {
      const currentGeometry = geometry();
      if (currentGeometry !== pos.geometry) {
        pos.geometry = currentGeometry;
        // Keyboard transitions must preserve the latest user-chosen position too.
        pos.free = false; pos.userScrollPending = false;
      } else if (pos.free && pos.userScrollPending && !pos.closing) {
        rememberTarget(); pos.userScrollPending = false; settle();
      }
      pos.align(); schedule();
      if (editPosition === pos && pos.closing && !pos.saving) {
        host.clearTimeout(pos.timer);
        pos.timer = host.setTimeout(releaseEditPosition, 500);
      }
    };
    doc.addEventListener('scroll', pos.changed, { ...opts, capture: true });
    pos.keyboard?.addEventListener('geometrychange', pos.changed, opts);
  }
  function layoutOverlays() {
    const v = viewport();
    if (inlineEdit) {
      const owner = inlineEdit.input.ownerDocument;
      const rect = hostRect(inlineEdit.input.getBoundingClientRect(), owner);
      const base = editOrigin.getBoundingClientRect();
      const shapeKey = `${rect.width},${rect.height},${v.width}:${inlineEdit.input.textContent}`;
      const redraw = inlineEdit.shapeKey !== shapeKey;
      const rects = redraw ? [...inlineEdit.input.getClientRects()].map(r => hostRect(r, owner)).filter(r => r.height > 0 && r.width > 0) : [];
      const multiline = redraw ? rects.length > 1 || inlineEdit.input.textContent.includes('\n') : inlineEdit.multiline;
      inlineEdit.shapeKey = shapeKey; inlineEdit.multiline = multiline;
      inlineEdit.input.classList.toggle('tsd-inline-multiline', multiline);
      inlineFrame.hidden = !multiline;
      if (multiline) {
        position(inlineFrame, { x: rect.left - base.left - 3, y: rect.top - base.top - 3 });
        inlineFrame.style.width = `${Math.max(8, rect.width + 6)}px`;
        inlineFrame.style.height = `${Math.max(8, rect.height + 6)}px`;
        if (redraw) {
        // Join adjacent line boxes at the line-gap midpoint, retaining short end lines.
        const lines = [];
        for (const r of rects.sort((a, b) => a.top - b.top || a.left - b.left)) {
          const last = lines.at(-1);
          if (last && Math.abs(last.top - r.top) < 2) {
            last.left = Math.min(last.left, r.left); last.right = Math.max(last.right, r.right); last.bottom = Math.max(last.bottom, r.bottom);
          } else lines.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
        }
        const x = value => value - rect.left + 3, y = value => value - rect.top + 3;
        const padX = 3, padY = 1.5;
        const points = [];
        if (lines.length) {
          points.push([x(lines[0].left) - padX, y(lines[0].top) - padY], [x(lines[0].right) + padX, y(lines[0].top) - padY]);
          for (let i = 0; i < lines.length - 1; i++) {
            const middle = y((lines[i].bottom + lines[i + 1].top) / 2);
            points.push([x(lines[i].right) + padX, middle], [x(lines[i + 1].right) + padX, middle]);
          }
          const last = lines.at(-1);
          points.push([x(last.right) + padX, y(last.bottom) + padY], [x(last.left) - padX, y(last.bottom) + padY]);
          for (let i = lines.length - 1; i > 0; i--) {
            const middle = y((lines[i - 1].bottom + lines[i].top) / 2);
            points.push([x(lines[i].left) - padX, middle], [x(lines[i - 1].left) - padX, middle]);
          }
        }
        const d = buildRoundedPolygonPath(points, 5);
        const geometry = `${rect.width},${rect.height}:${d}`;
        if (inlineEdit.frameGeometry !== geometry) {
        inlineEdit.frameGeometry = geometry;
        const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('width', Math.max(8, rect.width + 6)); svg.setAttribute('height', Math.max(8, rect.height + 6));
        const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', d);
        path.setAttribute('fill', inlineEdit.frameSelection ? 'rgba(34,38,44,.12)' : 'color-mix(in srgb, var(--SmartThemeQuoteColor, var(--SmartThemeBodyColor, #80bfa5)) 8%, transparent)');
        path.setAttribute('stroke', inlineEdit.frameSelection ? 'rgba(225,232,240,.58)' : 'color-mix(in srgb, var(--SmartThemeQuoteColor, var(--SmartThemeBodyColor, #80bfa5)) 70%, transparent)');
        path.setAttribute('stroke-width', '1.25'); path.setAttribute('stroke-dasharray', '4 3');
        path.setAttribute('stroke-linejoin', 'round'); svg.append(path);
        inlineFrame.replaceChildren(svg);
        }
        }
      }
      const bounds = inlineActions.getBoundingClientRect();
      const x = Math.max(v.left + 8, Math.min(rect.right - bounds.width, v.left + v.width - bounds.width - 8));
      const y = Math.max(v.top + 8, Math.min(rect.bottom + 8, v.top + v.height - bounds.height - 8));
      position(inlineActions, { x: x - base.left, y: y - base.top });
    }
    // Fixed elements otherwise use the layout viewport, which can extend offscreen
    // when a mobile browser zooms, pans or changes its visible height.
    position(overlay, { x: v.left, y: v.top });
    overlay.style.width = `${v.width}px`; overlay.style.height = `${v.height}px`;
    if (panelMode === 'replace' && pending) {
      panel.style.width = `${Math.min(304, Math.max(1, v.width - 16))}px`; panel.style.height = 'auto';
      panelDialog.style.maxHeight = `${Math.max(1, Math.min(240, v.height - 16))}px`;
      const rects = [...pending.range.getClientRects()];
      const visible = rects.filter(r => r.bottom >= v.top && r.top <= v.top + v.height);
      const rect = visible.at(-1) || rects.at(-1);
      if (rect) {
        const height = panel.getBoundingClientRect().height;
        placeToolbar({ x: rect.right + 12, y: rect.bottom + height + 22 <= v.top + v.height ? rect.bottom + 22 : rect.top - height - 16 }, v, panel, visible);
      }
    } else {
      position(panel, { x: v.left, y: v.top }); panel.style.width = `${v.width}px`; panel.style.height = `${v.height}px`;
      panelDialog.style.maxHeight = showingChangelog ? 'min(560px, 100%)' : '100%';
    }
    if (!notice.hidden) layoutNotice(v);
  }
  function layoutNotice(v) {
    const css = host.getComputedStyle(overlay);
    const left = parseFloat(css.paddingLeft) || 12, right = parseFloat(css.paddingRight) || 12;
    const top = parseFloat(css.paddingTop) || 12, bottom = parseFloat(css.paddingBottom) || 12;
    notice.style.maxWidth = `${Math.max(1, v.width - left - right)}px`;
    notice.style.maxHeight = `${Math.max(1, v.height - top - bottom)}px`;
    const r = notice.getBoundingClientRect();
    const x = v.left + left + Math.max(0, (v.width - left - right - r.width) / 2);
    position(notice, { x, y: noticeTop(v, r.height, top, bottom) });
  }
  function blocked() {
    const c = context();
    return generationActive() || busy;
  }
  function latestButtonGroupVisible() {
    const latest = doc.querySelector('#chat .last_mes');
    if (!latest) return null;
    const buttons = latest.querySelector('.mes_buttons');
    if (!buttons) return null;
    const style = host.getComputedStyle(buttons);
    const containerVisible = !!buttons.getClientRects().length && style.display !== 'none' && style.visibility !== 'hidden';
    if (containerVisible) return nativeButtonGroupVisible(true, []);
    if (style.display === 'none' || style.visibility === 'hidden') return nativeButtonGroupVisible(false, []);
    const children = [...buttons.querySelectorAll('.mes_button, .extraMesButtons > *, .menu_button')].map(button => {
      const buttonStyle = host.getComputedStyle(button);
      return buttonStyle.display !== 'none' && buttonStyle.visibility !== 'hidden' && !!button.getClientRects().length;
    });
    return nativeButtonGroupVisible(false, children);
  }
  function generationActive() {
    if (doc.body?.dataset.generating === 'true') return true;
    const c = context();
    if (c.streamingProcessor && !c.streamingProcessor.isFinished) return true;
    // The native last message buttons are hidden while SillyTavern is generating.
    // Their return also reconciles a missed end event without weakening AFTER_COMMANDS.
    if (generating && latestButtonGroupVisible() === true) generating = false;
    return generating;
  }
  function snapshot(id) {
    const c = context(), token = c.chat[id];
    const message = getMessages(id)[0];
    if (!token || !message || typeof message.message !== 'string') return null;
    return { chat: c.getCurrentChatId?.() ?? c.chatId, character: c.characterId, group: c.groupId, id, swipe: token.swipe_id, text: message.message, token,
      editing: !!doc.querySelector(`.mes[mesid="${id}"] .edit_textarea`) };
  }
  function areaOf(node) {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    return el?.closest('.tsd-raw, .mes_text');
  }
  function sourceAreaForFrame(owner) {
    try {
      let current = owner;
      while (current !== doc) {
        const frame = current.defaultView?.frameElement;
        if (!frame?.isConnected || frame.contentDocument !== current) return null;
        if (frame.ownerDocument === doc) return areaOf(frame) || null;
        current = frame.ownerDocument;
      }
    } catch { return null; }
    return null;
  }
  function iframeDiagnostic(owner = selectionDocument) {
    const report = {
      version: stopStartup.status?.version || 'unknown',
      selectionDocumentIsMain: owner === doc,
      selectionDocumentScanned: frameDocuments.has(owner),
      selectionFrameCount: 0,
      frames: [],
      reachedMainDocument: false,
      chainFailure: '',
      sourceAreaFound: false,
      sourceAreaClass: '',
      messageFound: false,
      messageId: null,
      frameConnectedToMessage: false,
      maskOnly: false,
    };
    if (owner === doc) return report;
    try {
      let current = owner;
      const chain = [];
      while (current !== doc && chain.length < 12) {
        const frame = current.defaultView?.frameElement;
        if (!frame) {
          report.chainFailure = 'frameElement 不可访问或不存在';
          chain.push({ frameElementFound: false });
          break;
        }
        const entry = {
          frameElementFound: true,
          connected: !!frame.isConnected,
          ownerIsMain: frame.ownerDocument === doc,
          contentDocumentMatches: false,
          inMessage: false,
          inTextArea: false,
        };
        try { entry.contentDocumentMatches = frame.contentDocument === current; } catch { entry.contentDocumentReadable = false; }
        if (!entry.connected) report.chainFailure ||= 'iframe 已脱离文档';
        else if (!entry.contentDocumentMatches) report.chainFailure ||= 'contentDocument 与选区文档不匹配';
        try {
          entry.inMessage = !!frame.closest('#chat .mes[mesid]');
          entry.inTextArea = !!frame.closest('.tsd-raw, .mes_text');
          const area = areaOf(frame);
          if (frame.ownerDocument === doc && area) {
            const row = area.closest('.mes[mesid]');
            const id = Number(row?.getAttribute('mesid'));
            report.sourceAreaFound = true;
            report.sourceAreaClass = area.className || area.tagName.toLowerCase();
            report.messageFound = Number.isInteger(id) && id >= 0;
            report.messageId = report.messageFound ? id : null;
            report.frameConnectedToMessage = report.messageFound;
          }
        } catch { entry.domLookupError = true; }
        chain.push(entry);
        if (frame.ownerDocument === doc) { report.reachedMainDocument = true; break; }
        current = frame.ownerDocument;
      }
      if (!report.chainFailure && !report.reachedMainDocument) report.chainFailure = '父级链未到达主文档';
      if (!report.chainFailure && !report.sourceAreaFound) report.chainFailure = '主文档中未找到 .mes_text 或 .tsd-raw';
      if (!report.chainFailure && !report.messageFound) report.chainFailure = '正文容器未归属到 .mes[mesid]';
      report.frames = chain;
      report.selectionFrameCount = chain.length;
      const sel = owner.getSelection();
      if (sel && !sel.isCollapsed && sel.rangeCount === 1) {
        const range = sel.getRangeAt(0);
        const start = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
        report.selectionStartTag = start?.tagName?.toLowerCase() || '';
        report.selectionStartContentEditable = !!start?.closest('[contenteditable]:not([contenteditable="false"])');
      }
      report.maskOnly = !report.messageFound || !report.sourceAreaFound;
    } catch (error) {
      report.diagnosticError = String(error);
    }
    return report;
  }
  function messageFrameFor(owner) {
    try {
      let current = owner;
      while (current !== doc) {
        const frame = current.defaultView?.frameElement;
        if (!frame?.isConnected || frame.contentDocument !== current) return null;
        if (frame.ownerDocument === doc) return frame;
        current = frame.ownerDocument;
      }
    } catch { return null; }
    return null;
  }
  function stopHorizontalNavigation(event) {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') event.stopPropagation();
  }
  function locateSource(area, range, text) {
    return area.classList.contains('tsd-raw') ? locateStructured(area, range, text) : locateRenderedContext(area, range, text);
  }
  function locateRenderedContext(area, range, text, mode = 'edit') {
    if (!area.contains(range.startContainer) || !area.contains(range.endContainer) || area.classList.contains('tsd-raw')) return null;
    let shown = '';
    const boundaries = new WeakMap(), textPoints = new WeakMap();
    function walk(node) {
      if (node.nodeType === 3) {
        const css = host.getComputedStyle(node.parentElement);
        const transform = css.textTransform;
        const collapses = ['normal', 'nowrap'].includes(css.whiteSpace);
        const previous = node.previousSibling, next = node.nextSibling;
        const block = el => el?.nodeType === 1 && /^(block|flow-root|list-item)$/.test(host.getComputedStyle(el).display);
        // Serializer whitespace between paragraphs is not another paragraph break.
        // Preserve a boundary entry for every DOM offset even when no text is emitted.
        const formatting = collapses && /^\s+$/.test(node.data) && (block(previous) || block(next));
        const skip = !formatting && ['normal', 'nowrap'].includes(css.whiteSpace) && previous?.nodeName === 'BR'
          ? (node.data.match(/^\r?\n/)?.[0].length || 0) : 0;
        const points = [shown.length];
        let offset = 0;
        for (const char of node.data) {
          const value = transform === 'uppercase' ? char.toUpperCase() : transform === 'lowercase' ? char.toLowerCase() : char;
          if (char.length === 2) points.push(undefined);
          if (!formatting && offset >= skip) shown += value;
          offset += char.length; points.push(shown.length);
        }
        textPoints.set(node, points);
      }
      else if (node.nodeType === 1) {
        // Ordinary containers are traversed regardless of their tag name.
        // Controls and embedded surfaces do not expose ordinary message text.
        if (node.matches('input,textarea,select,button,iframe,object,embed,canvas,video,audio,script,style,template') || node.shadowRoot) {
          return;
        }
        const css = host.getComputedStyle(node);
        if (node.hidden || css.display === 'none' || css.visibility !== 'visible' || Number(css.opacity) === 0) {
          return;
        }
        if (node.tagName === 'BR') shown += '\n';
        else {
          const points = [shown.length];
          for (const child of node.childNodes) { walk(child); points.push(shown.length); }
          boundaries.set(node, points);
          if (node.tagName === 'P' || (node !== area && css.display === 'block')) shown += '\n\n';
        }
      } else if (node.nodeType === 8) { return;
      } else throw new Error('Unknown node');
    }
    function boundary(node, offset) {
      return node.nodeType === 3 ? textPoints.get(node)?.[offset] : boundaries.get(node)?.[offset];
    }
    try {
      walk(area);
      const from = boundary(range.startContainer, range.startOffset), to = boundary(range.endContainer, range.endOffset);
      if (mode === 'preview') return previewSelection(text, shown, from, to);
      const strict = area.ownerDocument !== doc ||
        Array.from(area.querySelectorAll('pre,code')).some(node => range.intersectsNode(node));
      const located = strict ? locateContext(text, shown, from, to)
        : locateRenderedText(text, shown, from, to);
      return located ? { ...located, shown, from, to } : null;
    } catch { return null; }
  }
  function locateStructured(area, range, text) {
    if (!area.contains(range.startContainer) || !area.contains(range.endContainer)) return null;
    const prefix = doc.createRange();
    prefix.selectNodeContents(area); prefix.setEnd(range.startContainer, range.startOffset);
    const from = prefix.toString().length;
    prefix.setEnd(range.endContainer, range.endOffset);
    const to = prefix.toString().length;
    if (from >= to) return null;
    if (area.classList.contains('tsd-raw')) {
      return area.textContent === text ? { start: from, end: to } : null;
    }
    if (text.length > 200000) return null;
    // Match the whole message in order. Only explicit DOM structures may consume
    // source newlines/format markers; never search ahead for a matching substring.
    const offsets = [], markers = [];
    let at = 0, count = 0;
    function fail() { throw new Error('Uncertain source mapping'); }
    function newline(min, max) {
      let n = 0;
      while (n < max && (text[at] === '\n' || text.slice(at, at + 2) === '\r\n')) {
        at += text[at] === '\r' ? 2 : 1; n++;
      }
      if (n < min) fail();
    }
    function marker(value) {
      if (!text.startsWith(value, at)) fail();
      markers.push([at, at + value.length]); at += value.length;
    }
    function walk(node) {
      if (++count > 4000) fail();
      if (node.nodeType === 8) return;
      if (node.nodeType === 3) {
        for (let i = 0; i < node.length; i++) {
          if (node.data[i] !== text[at]) fail();
          offsets.push(at++);
        }
        return;
      }
      if (node.nodeType !== 1) fail();
      const tag = node.tagName;
      if (node !== area && !['CONTENT', 'DIV', 'P', 'BR', 'SPAN', 'Q', 'STRONG', 'B', 'EM', 'I', 'S', 'DEL', 'CODE'].includes(tag)) fail();
      const css = host.getComputedStyle(node);
      if (node.hidden || node.hasAttribute('contenteditable') || css.display === 'none' || css.visibility !== 'visible' ||
          Number(css.opacity) === 0 || css.textTransform !== 'none' || css.order !== '0' ||
          /flex|grid/.test(css.display)) fail();
      for (const pseudo of ['::before', '::after']) {
        const content = host.getComputedStyle(node, pseudo).content;
        if (content && !['none', 'normal', '""', "''"].includes(content)) fail();
      }
      if (tag === 'BR') { newline(1, 1); return; }
      let wrap = null;
      if (['STRONG', 'B', 'EM', 'I', 'S', 'DEL', 'CODE'].includes(tag)) {
        const options = ['STRONG', 'B'].includes(tag) ? ['**', '__'] :
          ['EM', 'I'].includes(tag) ? ['*', '_'] : ['S', 'DEL'].includes(tag) ? ['~~'] : ['`'];
        wrap = options.find(s => text.startsWith(s, at));
        // Literal inline HTML is outside the supported grammar as well.
        if (!wrap) fail();
        marker(wrap);
      }
      const children = Array.from(node.childNodes);
      let previous = null;
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (previous?.nodeName === 'BR' && child.nodeType === 3 && /^[\r\n]/.test(child.data)) {
          if (!['normal', 'nowrap'].includes(css.whiteSpace)) fail();
          // HTML serializers often emit a source newline immediately after <br>.
          // It collapses in normal CSS and must not consume a second raw newline.
          const skip = child.data.startsWith('\r\n') ? 2 : 1;
          for (let j = 0; j < skip; j++) offsets.push(null);
          for (let j = skip; j < child.length; j++) {
            if (child.data[j] !== text[at]) fail();
            offsets.push(at++);
          }
          previous = child; continue;
        }
        const next = children.slice(i + 1).find(n => n.nodeType !== 3 || !/^[\r\n]*$/.test(n.data));
        const formatting = child.nodeType === 3 && /^[\r\n]+$/.test(child.data) &&
          ((previous?.nodeName === 'P' && (!next || next.nodeName === 'P')) ||
           (previous?.nodeName === 'BR') || (!previous && next?.nodeName === 'P'));
        if (formatting) { for (let j = 0; j < child.length; j++) offsets.push(null); continue; }
        if (child.nodeName === 'P' && previous?.nodeName === 'P') newline(2, Infinity);
        walk(child); previous = child;
      }
      if (wrap) marker(wrap);
    }
    try {
      walk(area);
      if (at !== text.length || offsets.length !== area.textContent.length) return null;
      // Endpoints on generated whitespace are not a reliable deletion boundary.
      const start = offsets[from], last = offsets[to - 1];
      if (!Number.isInteger(start) || !Number.isInteger(last)) return null;
      const end = last + 1;
      if (markers.some(([a, b]) => a < end && b > start)) return null;
      deleteSlice(text, start, end);
      return { start, end };
    } catch { return null; }
  }
  const masks = new Map(), frameDocuments = new Map();
  let selectionDocument = doc;
  const maskCSS = `.tsd-mask{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:0 0 .32em var(--tsd-mask-ink),0 0 .48em var(--tsd-mask-ink)!important;border:0!important;outline:0!important;background:transparent!important;box-shadow:none!important;cursor:pointer}`;
  style.textContent += maskCSS;
  function applyMaskStrength(span) {
    const color = span.style.getPropertyValue('--tsd-mask-ink');
    const entry = maskStyles.find(s => s.id === config.maskStyle) || maskStyles[0];
    span.style.setProperty('color', 'transparent', 'important');
    span.style.setProperty('-webkit-text-fill-color', 'transparent', 'important');
    // Reset all style-owned properties so changing styles never leaves old effects behind.
    const defaults = { background: 'transparent', 'text-shadow': 'none', 'border-radius': '0', 'box-shadow': 'none', filter: 'none', 'mask-image': entry.id === 'classic' ? 'none' : 'linear-gradient(to right, transparent, black 3px, black calc(100% - 3px), transparent)' };
    for (const [property, value] of Object.entries(defaults)) span.style.setProperty(property, value, 'important');
    if (!entry.overlay) for (const [property, value] of Object.entries(entry.paint?.(color, config.maskStrength) || {})) span.style.setProperty(property, value, 'important');
    span.style.setProperty('box-decoration-break', 'clone', 'important');
    span.style.setProperty('-webkit-box-decoration-break', 'clone', 'important');
  }
  function renderMaskPreview() {
    maskSampleText.style.setProperty('--tsd-mask-ink', host.getComputedStyle(maskSample).color);
    applyMaskStrength(maskSampleText);
    renderMaskLayers();
  }
  // Keep original text in flow; draw the visual effect per line in a separate,
  // non-interactive SVG so inline formatting cannot split a continuous strip.
  const maskLayers = new Map();
  const maskAnchors = new Map();
  function renderMaskLayers() {
    const entry = maskStyles.find(s => s.id === config.maskStyle) || maskStyles[0];
    const groups = new Map();
    for (const [span, key] of masks) if (span.isConnected) {
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(span);
    }
    if (!panel.hidden && maskAppearance.open) groups.set(maskSampleText, [maskSampleText]);
    for (const [key, state] of maskLayers) if (!entry.overlay || !groups.has(key)) {
      state.svg.remove(); maskLayers.delete(key);
    }
    for (const [anchor, position] of maskAnchors) if (![...maskLayers.values()].some(state => state.anchor === anchor)) {
      if (position.value) anchor.style.setProperty('position', position.value, position.priority);
      else anchor.style.removeProperty('position');
      maskAnchors.delete(anchor);
    }
    if (!entry.overlay) return;
    for (const [key, spans] of groups) {
      const owner = spans[0].ownerDocument, view = owner.defaultView;
      let state = maskLayers.get(key);
      if (!state) {
        const anchor = key === maskSampleText ? maskSample : spans[0].closest('.mes') || owner.body;
        if (view.getComputedStyle(anchor).position === 'static') {
          maskAnchors.set(anchor, { value: anchor.style.getPropertyValue('position'), priority: anchor.style.getPropertyPriority('position') });
          anchor.style.setProperty('position', 'relative', 'important');
        }
        const svg = owner.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.classList.add(key === maskSampleText ? 'tsd-mask-preview-layer' : 'tsd-mask-layer');
        svg.setAttribute('aria-hidden', 'true');
        // The browser scrolls this layer with its message, even between script frames.
        svg.style.cssText = 'position:absolute!important;left:0!important;top:0!important;width:1px!important;height:1px!important;display:block!important;pointer-events:none!important;overflow:visible!important;z-index:1!important';
        anchor.append(svg); state = { svg, anchor, signature: '' }; maskLayers.set(key, state);
      }
      const origin = state.svg.getBoundingClientRect();
      const glyphs = [], lines = [];
      for (const span of spans) {
        const css = view.getComputedStyle(span);
        if (css.visibility !== 'visible' || !span.getClientRects().length) continue;
        const walker = owner.createTreeWalker(span, 4);
        for (let node; (node = walker.nextNode());) {
          let offset = 0;
          for (const char of node.data) {
            const range = owner.createRange(); range.setStart(node, offset); offset += char.length; range.setEnd(node, offset);
            const rect = range.getBoundingClientRect();
            if (!rect.width || !rect.height || /[\r\n]/.test(char)) continue;
            const glyph = { char, x: rect.x - origin.x, y: rect.y - origin.y, width: rect.width, height: rect.height,
              ink: span.style.getPropertyValue('--tsd-mask-ink'), font: css.font, size: parseFloat(css.fontSize) };
            glyphs.push(glyph);
            const center = glyph.y + rect.height / 2;
            let line = lines.find(l => Math.abs(l.center - center) < Math.min(l.height, rect.height) * .4);
            if (!line) { line = { x: glyph.x, right: glyph.x + rect.width, y: glyph.y, height: rect.height, center, ink: glyph.ink, glyphs: [] }; lines.push(line); }
            else { line.x = Math.min(line.x, glyph.x); line.right = Math.max(line.right, glyph.x + rect.width); }
            line.glyphs.push(glyph);
          }
        }
      }
      const signature = JSON.stringify([entry.id, config.maskStrength, glyphs]);
      if (state.signature === signature) continue;
      state.signature = signature;
      const svg = state.svg; svg.replaceChildren();
      const create = (tag, attrs, parent = svg) => {
        const el = owner.createElementNS(svg.namespaceURI, tag);
        for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
        parent.append(el); return el;
      };
      const s = config.maskStrength / 100, id = `tsd-mask-${uid()}`;
      const defs = create('defs', {});
      const filter = create('filter', { id, x: '-50%', y: '-100%', width: '200%', height: '300%', 'color-interpolation-filters': 'sRGB' }, defs);
      const horizontal = entry.id === 'horizontal';
      const radius = entry.id === 'blur' ? .8 + s * 5.2 : entry.id === 'faded-blur' ? 1 + s * 5.5 : 2.5 + s * 6.5;
      create('feGaussianBlur', { stdDeviation: horizontal ? `${1 + s * 7.5} ${.2 + s * .8}` : radius }, filter);
      if (entry.id === 'faded-blur') create('feColorMatrix', { type: 'saturate', values: 1 - s * .9 }, filter);
      const inkGroup = create('g', { filter: `url(#${id})`, opacity: entry.id === 'faded-blur' ? .85 - s * .52 : 1 });
      if (entry.id !== 'frost') for (const glyph of glyphs) {
        const text = create('text', { x: glyph.x, y: glyph.y + glyph.height / 2, 'dominant-baseline': 'central', fill: glyph.ink,
          textLength: glyph.width, lengthAdjust: 'spacingAndGlyphs', 'xml:space': 'preserve' }, inkGroup);
        text.style.font = glyph.font; text.style.letterSpacing = '0'; text.textContent = glyph.char;
      }
      for (const line of lines) {
        if (entry.id !== 'frost') continue;
        const height = line.height * .8, y = line.center - height / 2;
        const padding = line.height * .16, x = line.x - padding, stripWidth = line.right - line.x + padding * 2;
        const gradientId = `${id}-${lines.indexOf(line)}`;
        const gradient = create('linearGradient', { id: gradientId, x1: '0', y1: '0', x2: '0', y2: '1' }, defs);
        for (const [offset, opacity] of [[0,0],[.22,.04+s*.46],[.5,.06+s*.54],[.78,.04+s*.46],[1,0]]) {
          create('stop', { offset, 'stop-color': 'white', 'stop-opacity': opacity }, gradient);
        }
        const maskId = `${gradientId}-fade`;
        const mask = create('mask', { id: maskId, maskUnits: 'userSpaceOnUse', x, y, width: stripWidth, height, 'mask-type': 'alpha' }, defs);
        create('rect', { x, y, width: stripWidth, height, fill: `url(#${gradientId})` }, mask);
        const colorsId = `${gradientId}-colors`;
        const colors = create('linearGradient', { id: colorsId, gradientUnits: 'userSpaceOnUse', x1: line.x, x2: line.right, y1: 0, y2: 0 }, defs);
        // Preserve each text run's color without splitting the continuous outer strip.
        const runs = [];
        for (const glyph of [...line.glyphs].sort((a, b) => a.x - b.x)) {
          const last = runs[runs.length - 1];
          if (last?.ink === glyph.ink) last.right = Math.max(last.right, glyph.x + glyph.width);
          else runs.push({ x: glyph.x, right: glyph.x + glyph.width, ink: glyph.ink });
        }
        for (let i = 0; i < runs.length; i++) {
          const run = runs[i], width = line.right - line.x;
          const left = i ? Math.max(line.x, run.x - 2) : line.x;
          const right = i < runs.length - 1 ? Math.min(line.right, run.right - 2) : line.right;
          create('stop', { offset: (left - line.x) / width, 'stop-color': run.ink }, colors);
          create('stop', { offset: Math.max(left - line.x, right - line.x) / width, 'stop-color': run.ink }, colors);
        }
        create('rect', { 'data-mask-line': '', x, y, width: stripWidth, height, rx: 3, fill: `url(#${colorsId})`, mask: `url(#${maskId})` });
      }
    }
  }
  function removeMasks(group) {
    // Moving text out of a wrapper can collapse a live Range; restore its endpoints.
    const selections = new Map();
    for (const owner of new Set([doc, ...[...masks.keys()].map(span => span.ownerDocument)])) {
      const s = owner.getSelection();
      if (s?.rangeCount && !s.isCollapsed) selections.set(owner, [s.anchorNode, s.anchorOffset, s.focusNode, s.focusOffset]);
    }
    for (const [span, key] of masks) {
      if (group && key !== group) continue;
      if (span.parentNode) span.replaceWith(...span.childNodes);
      masks.delete(span);
    }
    for (const [owner, [a, ao, f, fo]] of selections) {
      if (a?.isConnected && f?.isConnected) {
        try { owner.getSelection().setBaseAndExtent(a, ao, f, fo); } catch {}
      }
    }
    renderMaskLayers(); schedule();
  }
  const pinHint = '已设为开头，再次点击高亮区域可取消标记。';
  const pinCSS = '::highlight(tsd-head){background-color:color-mix(in srgb,var(--SmartThemeQuoteColor,#80bfa5) 34%,transparent)}';
  style.textContent += pinCSS;
  let head = null;
  function updatePin() {
    pinBadge.textContent = head ? '尾' : '头';
    pin.title = head ? '设为末尾，连接首尾选区' : '首尾选取：设为开头';
    pin.setAttribute('aria-label', pin.title);
  }
  updatePin();
  function cancelPin() {
    if (!head) return;
    head.registry?.delete('tsd-head');
    head.layer?.remove();
    head = null;
    if (notice.textContent === pinHint) { notice.hidden = true; host.clearTimeout(noticeTimer); }
    updatePin();
  }
  // Older WebViews have no Custom Highlight API. Paint a non-interactive
  // overlay there, keeping the original text nodes and saved Range intact.
  function paintPin() {
    if (!head?.layer) return;
    const { layer, range, owner } = head;
    const fragment = doc.createDocumentFragment();
    for (const r of range.getClientRects()) {
      if (!r.width || !r.height) continue;
      const box = owner.createElement('span');
      box.style.cssText = 'position:fixed;pointer-events:none;background:color-mix(in srgb,var(--SmartThemeQuoteColor,#80bfa5) 34%,transparent);';
      Object.assign(box.style, { left:r.left+'px', top:r.top+'px', width:r.width+'px', height:r.height+'px' });
      fragment.append(box);
    }
    layer.replaceChildren(fragment);
  }
  function cancelMarkedText(event) {
    if (!head || event.currentTarget !== head.owner || !head.area.contains(event.target)) return;
    if (![...head.range.getClientRects()].some(r => event.clientX >= r.left && event.clientX <= r.right &&
        event.clientY >= r.top && event.clientY <= r.bottom)) return;
    event.preventDefault(); event.stopImmediatePropagation();
    cancelPin(); schedule();
  }
  listen(doc, 'click', cancelMarkedText, true);
  listen(toolbar, 'click', e => { if (!pin.contains(e.target)) cancelPin(); }, true);
  listen(pin, 'click', () => {
    if (!config.pinEnabled || blocked() || inlineEdit || pending || panelMode) return;
    const current = readSelection();
    if (!current || current.maskOnly || !current.range.toString().trim()) return;
    const { id, area, range } = current, owner = area.ownerDocument;
    const snap = snapshot(id);
    const rawView = rawViews.get(id);
    if (!snap || snap.editing || (rawView && !sameSnapshot(rawView.snap, snap))) {
      cancelPin(); notify('消息已变化，请重新选择。'); return;
    }
    if (!head) {
      const win = owner.defaultView;
      head = { id, area, owner, range, snap, text:range.toString() };
      if (win.CSS?.highlights && win.Highlight) {
        head.registry = win.CSS.highlights;
        head.registry.set('tsd-head', new win.Highlight(range));
      } else {
        head.layer = owner.createElement('div');
        head.layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147482900';
        owner.body.append(head.layer); paintPin();
      }
      clearSelection(); toolbar.hidden = true; updatePin();
      if (!config.pinHintSeen) {
        config.pinHintSeen = true;
        if (saveConfig()) notify(pinHint);
      }
      schedule(); return;
    }
    const start = head.range;
    if (head.area !== area || !sameSnapshot(head.snap, snap) || !area.contains(start.commonAncestorContainer) ||
        start.collapsed || start.toString() !== head.text) {
      cancelPin(); notify('开头标记已失效，请重新选择。'); schedule(); return;
    }
    // Union both complete ranges, including overlap and reverse selection.
    const reverse = range.compareBoundaryPoints(host.Range.START_TO_START, start) < 0;
    const first = reverse ? range : start;
    const last = range.compareBoundaryPoints(host.Range.END_TO_END, start) > 0 ? range : start;
    const selection = owner.getSelection();
    endpointMemory = null;
    cancelPin();
    if (reverse) selection.setBaseAndExtent(last.endContainer, last.endOffset, first.startContainer, first.startOffset);
    else selection.setBaseAndExtent(first.startContainer, first.startOffset, last.endContainer, last.endOffset);
    selectionDocument = owner;
    schedule();
  });
  function maskClick(event) {
    const span = event.target.closest?.('.tsd-mask'), group = masks.get(span);
    if (!group || !span.ownerDocument.getSelection()?.isCollapsed) return;
    event.preventDefault(); event.stopPropagation(); removeMasks(group);
  }
  listen(doc, 'click', maskClick, true);
  function frameConnected(owner) {
    try {
      let current = owner;
      while (current !== doc) {
        const frame = current.defaultView?.frameElement;
        if (!frame?.isConnected || frame.contentDocument !== current) return false;
        if (frame.ownerDocument === doc) return !!frame.closest('#chat .mes[mesid]');
        current = frame.ownerDocument;
      }
      return true;
    } catch { return false; }
  }
  function scanFrames() {
    const found = new Set();
    function scan(owner) {
      for (const frame of owner.querySelectorAll(owner === doc ? '#chat .mes[mesid] iframe' : 'iframe')) {
        try {
          const child = frame.contentDocument;
          if (!child?.body || found.has(child)) continue;
          found.add(child);
          if (!frameDocuments.has(child)) {
            const css = child.createElement('style'); css.id = 'tsd-mask-style'; css.textContent = maskCSS + pinCSS; child.head.append(css);
            const selected = () => {
              const selection = child.getSelection();
              if (selection && !selection.isCollapsed && selection.rangeCount) selectionDocument = child;
              else if (selectionDocument === child) selectionDocument = doc;
              schedule();
            };
            const scrolled = () => schedule();
            child.addEventListener('selectionchange', selected);
            child.addEventListener('click', cancelMarkedText, true);
            child.addEventListener('click', maskClick, true);
            child.addEventListener('scroll', scrolled, true);
            child.defaultView.addEventListener('resize', scrolled);
            frameDocuments.set(child, () => {
              child.removeEventListener('click', cancelMarkedText, true);
              child.removeEventListener('selectionchange', selected); child.removeEventListener('click', maskClick, true);
              child.removeEventListener('scroll', scrolled, true); child.defaultView?.removeEventListener('resize', scrolled); css.remove();
            });
          }
          scan(child);
        } catch { /* Inaccessible frames have their own browser security boundary. */ }
      }
    }
    scan(doc);
    for (const [owner, release] of frameDocuments) if (!found.has(owner)) {
      if (head?.owner === owner) cancelPin();
      release(); frameDocuments.delete(owner);
      if (selectionDocument === owner) selectionDocument = doc;
    }
    for (const span of masks.keys()) if (!span.isConnected || !frameConnected(span.ownerDocument)) masks.delete(span);
  }
  const frameScanTimer = host.setInterval(scanFrames, 900);
  scanFrames();
  function readMaskSelection() {
    const owner = selectionDocument;
    if (!frameConnected(owner)) return null;
    const selection = owner.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
    const range = selection.getRangeAt(0);
    const element = node => node.nodeType === 1 ? node : node.parentElement;
    const start = element(range.startContainer), end = element(range.endContainer);
    const excluded = 'input,textarea,select,button,[contenteditable]:not([contenteditable="false"]),script,style';
    if (start?.closest(excluded) || end?.closest(excluded) || !range.toString().trim()) return null;
    const area = owner === doc ? areaOf(range.startContainer) : owner.body;
    if (!area || !area.contains(range.endContainer) || area.closest('.tsd-source-hidden')) return null;
    if (owner === doc && !area.closest('#chat .mes[mesid]')) return null;
    if (owner !== doc) {
      const sourceArea = sourceAreaForFrame(owner), row = sourceArea?.closest('.mes[mesid]');
      const id = Number(row?.getAttribute('mesid'));
      if (Number.isInteger(id) && id >= 0 && !row.querySelector('.edit_textarea')) {
        return { id, area: owner.body, sourceArea, owner, range: range.cloneRange(), frameArea: owner.body,
          messageFrame: messageFrameFor(owner), frameSelection: true };
      }
    }
    return { area, owner, range: range.cloneRange(), maskOnly: true };
  }
  function hostRect(rect, owner) {
    let left = rect.left, top = rect.top, width = rect.width, height = rect.height;
    while (owner !== doc) {
      const frame = owner.defaultView.frameElement, bounds = frame.getBoundingClientRect();
      const sx = bounds.width / (frame.offsetWidth || bounds.width), sy = bounds.height / (frame.offsetHeight || bounds.height);
      left = bounds.left + (frame.clientLeft + left) * sx; top = bounds.top + (frame.clientTop + top) * sy;
      width *= sx; height *= sy; owner = frame.ownerDocument;
    }
    return { left, top, right: left + width, bottom: top + height, width, height };
  }
  listen(maskButton, 'click', () => {
    const p = readMaskSelection();
    if (!p || blocked() || !config.maskEnabled) return;
    const { owner, area, range } = p, group = Symbol('mask'), parts = [];
    const walker = owner.createTreeWalker(area, 4);
    for (let node; (node = walker.nextNode());) {
      if (!range.intersectsNode(node) || !node.length || node.parentElement.closest('.tsd-mask,svg,script,style,textarea,input,button,select,[hidden],[contenteditable]:not([contenteditable="false"])')) continue;
      const a = node === range.startContainer ? range.startOffset : 0, b = node === range.endContainer ? range.endOffset : node.length;
      const css = owner.defaultView.getComputedStyle(node.parentElement);
      if (b > a && css.visibility === 'visible' && node.parentElement.getClientRects().length) parts.push({ node, a, b });
    }
    for (const { node, a, b } of parts.reverse()) {
      const color = owner.defaultView.getComputedStyle(node.parentElement).color;
      if (b < node.length) node.splitText(b);
      const text = a ? node.splitText(a) : node;
      const span = owner.createElement('span'); span.className = 'tsd-mask'; span.title = '点击解除这组打码';
      span.style.setProperty('--tsd-mask-ink', color);
      // Inline priority keeps theme text and background rules from exposing glyphs.
      span.style.setProperty('color', 'transparent', 'important');
      span.style.setProperty('-webkit-text-fill-color', 'transparent', 'important');
      applyMaskStrength(span);
      text.replaceWith(span); span.append(text); masks.set(span, group);
    }
    owner.getSelection()?.removeAllRanges(); clearSelection(); renderMaskLayers(); schedule();
  });
  listen(clearMasksButton, 'click', () => {
    removeMasks(); clearSelection(); toolbar.hidden = true; schedule();
  });
  function readSelection() {
    if (selectionDocument !== doc) return readMaskSelection();
    const selection = host.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
    const range = selection.getRangeAt(0), area = areaOf(range.startContainer);
    if (!area || area !== areaOf(range.endContainer) || !area.isConnected || area.closest('#tsd-confirm')) return null;
    if (area.classList.contains('tsd-source-hidden')) return null;
    const row = area.closest('.mes[mesid]');
    if (!row || row.querySelector('.edit_textarea')) return null;
    const id = Number(row.getAttribute('mesid'));
    if (!Number.isInteger(id) || id < 0) return null;
    return { id, area, range: range.cloneRange() };
  }
  // Message reads and text alignment belong only to explicit button actions.
  function captureSelection() {
    const current = readSelection();
    if (!current) return null;
    const { id, range } = current;
    const area = current.frameSelection ? current.sourceArea : current.area;
    const snap = snapshot(id); if (!snap) return null;
    if (current.frameSelection) {
      const selected = range.toString();
      const mapped = locateRenderedContext(current.frameArea, range, snap.text);
      const from = mapped?.from, to = mapped?.to;
      const shown = mapped?.shown;
      const located = Number.isInteger(from) && Number.isInteger(to)
        ? locateFrameSelection(snap.text, shown, from, to) : null;
      return { ...snap, start: located?.start, end: located?.end, mapped: !!located, area,
        selected, frameFrom: from, frameTo: to, frameShown: shown, range: range.cloneRange(), frameSelection: true, owner: current.owner, frameArea: current.frameArea,
        messageFrame: current.messageFrame };
    }
    const view = rawViews.get(id);
    if (view?.preview === area && !sameSnapshot(view.snap, snap)) {
      restoreRaw(); notify('消息已变化，请重新选择。'); schedule(); return null;
    }
    const prefix = doc.createRange(); prefix.selectNodeContents(area); prefix.setEnd(range.startContainer, range.startOffset);
    const start = prefix.toString().length;
    prefix.setEnd(range.endContainer, range.endOffset); const end = prefix.toString().length;
    if (start === end) return null;
    const located = locateSource(area, range, snap.text);
    return { ...snap, start: located?.start ?? start, end: located?.end ?? end, mapped: !!located, area, selected: range.toString(), range: range.cloneRange() };
  }
  function clearSelection() {
    endpointMemory = null;
    host.getSelection()?.removeAllRanges();
    for (const owner of frameDocuments.keys()) owner.getSelection()?.removeAllRanges();
    selectionDocument = doc; picked = null;
  }
  function locateCaptured(p) {
    if (p.frameSelection) {
      if (p.range.toString() !== p.selected) return null;
      const current = locateRenderedContext(p.frameArea, p.range, p.text);
      return current && current.from === p.frameFrom && current.to === p.frameTo && current.shown === p.frameShown
        ? locateFrameSelection(p.text, current.shown, p.frameFrom, p.frameTo) : null;
    }
    return locateSource(p.area, p.range, p.text);
  }
  function frameCaptureCurrent(p) {
    if (!p?.frameSelection) return true;
    const row = doc.querySelector(`.mes[mesid="${p.id}"]`), frame = p.messageFrame;
    return !!row && !!frame?.isConnected &&
      frame.closest('.mes[mesid]') === row && p.area === areaOf(frame) &&
      p.area.contains(frame) && frameConnected(p.owner) &&
      p.frameArea.contains(p.range.startContainer) && p.frameArea.contains(p.range.endContainer);
  }
  function captureEditableSelection() {
    removeMasks();
    const p = captureSelection();
    if (!p || blocked()) return null;
    if (!sameSnapshot(p, snapshot(p.id))) { notify('消息已变化，请重新选择。'); schedule(); return null; }
    if (!frameCaptureCurrent(p) || !p.area.isConnected || p.range.toString() !== p.selected) {
      notify('选中文字已变化，请重新选择。'); return null;
    }
    if (!p.mapped && !rawViews.has(p.id)) {
      const location = locateRenderedContext(p.frameArea || p.area, p.range, p.text, 'preview');
      openRawSelection(p, location, true);
      return null;
    }
    const located = locateCaptured(p);
    if (!p.mapped || !located || located.start !== p.start || located.end !== p.end) {
      notify('选区定位已变化，请重新选择。'); return null;
    }
    try { deleteSlice(p.text, p.start, p.end); } catch { notify('无法安全定位选区，请重新选择。'); return null; }
    if (!p.frameSelection && located.shown != null &&
        !Array.from(p.area.querySelectorAll('pre,code')).some(node => p.range.intersectsNode(node))) {
      p.renderedText = located.shown.slice(located.from, located.to);
    }
    return p;
  }
  async function saveEditedMessage(p, next, kind) {
    const keepRaw = rawViews.get(p.id)?.preview === p.area;
    const readingPosition = keepRaw ? captureReadingPosition() : null;
    restoreRaw(p.id); clearSelection();
    try {
      const metadata = context().chatMetadata;
      if (metadata) metadata.tainted = true;
      await setMessages([{ message_id: p.id, message: next }], { refresh: 'affected' });
      recordHistory(p, next, kind);
    } finally {
      const current = keepRaw ? snapshot(p.id) : null;
      const area = doc.querySelector(`.mes[mesid="${p.id}"] .mes_text`);
      if (current && area && (current.text === next || current.text === p.text) && sameSnapshot({ ...p, text: current.text }, current)) {
        showRaw({ ...current, area });
        preserveReadingPosition(readingPosition);
      }
      schedule();
    }
  }
  // A raw view hides the original nodes without replacing them. Keep a
  // separate Range in each view so clearing the system selection is harmless.
  function lineAt(range, end = false) {
    // Measure one character instead of materializing every line box of
    // a multi-screen selection. Fall back for element boundaries.
    const node = end ? range.endContainer : range.startContainer;
    const index = end ? range.endOffset - 1 : range.startOffset;
    if (node.nodeType === 3 && index >= 0 && index < node.length) {
      const unit = node.ownerDocument.createRange();
      unit.setStart(node, index); unit.setEnd(node, index + 1);
      const bounds = unit.getBoundingClientRect();
      if (bounds.height) return hostRect(bounds, node.ownerDocument);
    }
    const rects = range.getClientRects();
    const rect = rects[end ? rects.length - 1 : 0];
    if (!rect?.height) return null;
    return hostRect(rect, range.startContainer.ownerDocument);
  }
  function readingWindow() {
    const v = viewport(), chat = doc.querySelector('#chat')?.getBoundingClientRect();
    return { top: Math.max(v.top, chat?.top ?? v.top),
      bottom: Math.min(v.top + v.height, chat?.bottom ?? v.top + v.height) };
  }
  function visibleLine(range, end) {
    const line = lineAt(range, end), window = readingWindow();
    return line && line.bottom > window.top && line.top < window.bottom ? line : null;
  }
  function alignLine(area, range, end, y) {
    for (let el = area.parentElement; el; el = el.parentElement) {
      if (el !== doc.scrollingElement && !/(auto|scroll)/.test(host.getComputedStyle(el).overflowY)) continue;
      if (el.scrollHeight <= el.clientHeight) continue;
      const line = lineAt(range, end);
      if (!line) return;
      const delta = line.top - y;
      if (Math.abs(delta) < 1) return;
      // Theme smooth scrolling would animate through the wrong paragraphs.
      el.scrollTo({top: el.scrollTop + delta, left: el.scrollLeft, behavior:'instant'});
    }
  }
  function returnLine(view) {
    if (!view?.reading || !view.source.isConnected) return null;
    const { original, preview, end } = view.reading;
    if (!original.startContainer.isConnected || !preview.startContainer.isConnected) return null;
    // Use the current screen coordinate, not a saved scrollTop. If the
    // reader left this passage, use the new visible text instead.
    for (const edge of [end, !end]) {
      const line = visibleLine(preview, edge);
      if (line) return { area: view.source, range: original, end: edge, y: line.top };
    }
    return null;
  }
  function restoreRaw(id, returnPosition = false) {
    removeMasks();
    const views = id === undefined ? [...rawViews.values()] : [rawViews.get(id)].filter(Boolean);
    if (!views.length) return;
    cancelPin();
    const line = returnPosition && views.length === 1 && returnLine(views[0]);
    const readingPosition = returnPosition && !line ? captureReadingPosition() : null;
    for (const view of views) {
      view.source.classList.remove('tsd-source-hidden'); view.preview.remove(); rawViews.delete(view.snap.id);
    }
    raw = [...rawViews.values()].at(-1) || null;
    clearSelection(); floating.hidden = true;
    if (line) alignLine(line.area, line.range, line.end, line.y);
    else preserveReadingPosition(readingPosition);
  }
  function showRaw(p) {
    cancelPin();
    removeMasks();
    const source = p.area;
    const text = doc.createElement('div'); text.className = 'tsd-raw'; text.textContent = p.text;
    const typography = host.getComputedStyle(source);
    for (const property of ['font-family', 'font-size', 'font-weight', 'font-style', 'font-stretch', 'line-height', 'letter-spacing', 'word-spacing']) {
      text.style.setProperty(property, typography.getPropertyValue(property));
    }
    source.after(text); source.classList.add('tsd-source-hidden'); raw = { source, preview: text, snap: p };
    rawViews.set(p.id, raw); clearSelection();
    return text;
  }
  function visibleFloor() {
    const chat = doc.querySelector('#chat');
    if (!chat) return null;
    const v = viewport(), bounds = chat.getBoundingClientRect();
    const top = Math.max(v.top, bounds.top), bottom = Math.min(v.top + v.height, bounds.bottom);
    const left = Math.max(v.left, bounds.left), right = Math.min(v.left + v.width, bounds.right);
    if (bottom <= top || right <= left) return null;
    const middle = (top + bottom) / 2;
    let best = null, distance = Infinity;
    for (const row of chat.querySelectorAll('.mes[mesid]')) {
      const rect = row.getBoundingClientRect(), id = Number(row.getAttribute('mesid'));
      if (!Number.isInteger(id) || id < 0 || !row.getClientRects().length || rect.bottom <= top || rect.top >= bottom || rect.right <= left || rect.left >= right || row.querySelector('.edit_textarea')) continue;
      const area = rawViews.get(id)?.preview || row.querySelector('.mes_text');
      if (!area?.isConnected) continue;
      const d = Math.max(rect.top - middle, middle - rect.bottom, 0);
      if (d < distance) { distance = d; best = { id, area }; }
    }
    return best;
  }
  function captureReadingPosition() {
    const target = visibleFloor();
    if (!target) return null;
    const row = target.area.closest('.mes[mesid]'), rect = row.getBoundingClientRect();
    const chat = doc.querySelector('#chat').getBoundingClientRect(), v = viewport();
    const y = Math.max(rect.top, Math.min(rect.bottom,
      (Math.max(chat.top, v.top) + Math.min(chat.bottom, v.top + v.height)) / 2));
    const containers = [];
    for (let element = row.parentElement; element; element = element.parentElement) {
      if (element === doc.scrollingElement || /(auto|scroll)/.test(host.getComputedStyle(element).overflowY)) {
        const top = element === doc.scrollingElement ? 0 : element.getBoundingClientRect().top;
        containers.push({ element, offset: y - top });
      }
    }
    const area = target.area, candidates = [], walker = doc.createTreeWalker(area, 4);
    let node;
    while ((node = walker.nextNode())) {
      if (!node.data.trim() || node.parentElement.closest('script,style,textarea,button')) continue;
      const range = doc.createRange(); range.selectNodeContents(node);
      if (!range.getClientRects().length) continue;
      const bounds = range.getBoundingClientRect();
      if (bounds.bottom < Math.max(chat.top, v.top) || bounds.top > Math.min(chat.bottom, v.top + v.height)) continue;
      // Find a character near the reading line even in a single long raw text node.
      let low = 0, high = node.length - 1;
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        range.setStart(node, middle); range.setEnd(node, middle + 1);
        if (range.getBoundingClientRect().bottom < y) low = middle + 1; else high = middle;
      }
      range.setStart(node, low); range.setEnd(node, low + 1);
      const point = range.getBoundingClientRect();
      const lineStart = node.data.lastIndexOf('\n', low - 1) + 1;
      const lineEnd = node.data.indexOf('\n', low);
      const start = Math.max(lineStart, low - 32), end = Math.min(lineEnd < 0 ? node.length : lineEnd, low + 48);
      const snippet = node.data.slice(start, end);
      if (snippet.trim().length < 8) continue;
      candidates.push({ snippet, offset: low - start, y: point.top, distance: Math.abs(point.top - y) });
    }
    candidates.sort((a, b) => a.distance - b.distance);
    return { row, fraction: rect.height ? (y - rect.top) / rect.height : 0, containers, candidates };
  }
  function preserveReadingPosition(anchor) {
    if (!anchor?.row.isConnected) return;
    const id = Number(anchor.row.getAttribute('mesid'));
    const area = rawViews.get(id)?.preview || anchor.row.querySelector('.mes_text');
    const nodes = [], walker = doc.createTreeWalker(area, 4);
    let node, text = '';
    while ((node = walker.nextNode())) { nodes.push({ node, start: text.length }); text += node.data; }
    let match = null;
    for (const candidate of anchor.candidates) {
      const at = text.indexOf(candidate.snippet);
      if (at < 0 || text.indexOf(candidate.snippet, at + 1) >= 0) continue;
      const offset = at + candidate.offset;
      const entry = nodes.find(item => item.start <= offset && item.start + item.node.length > offset);
      if (!entry) continue;
      const range = doc.createRange();
      range.setStart(entry.node, offset - entry.start); range.setEnd(entry.node, offset - entry.start + 1);
      if (!range.getClientRects().length || !range.getBoundingClientRect().height) continue;
      match = { range, y: candidate.y }; break;
    }
    // Recompute geometry from inner to outer scroll containers after reflow.
    for (const { element, offset } of anchor.containers) {
      if (!element.isConnected) continue;
      const rect = anchor.row.getBoundingClientRect();
      const top = element === doc.scrollingElement ? 0 : element.getBoundingClientRect().top;
      const delta = match ? match.range.getBoundingClientRect().top - match.y
        : rect.top + rect.height * anchor.fraction - top - offset;
      element.scrollTo({ top: element.scrollTop + delta,
        left: element.scrollLeft, behavior: 'instant' });
    }
  }
  function setEyeState(button, isRaw, draggable = false) {
    button.title = (isRaw ? '当前为原文，恢复正常显示' : '当前为正常显示，查看原文') + (draggable ? '（可拖动）' : '');
    button.setAttribute('aria-label', button.title); button.setAttribute('aria-pressed', String(isRaw));
    button.firstElementChild.className = `fa-solid ${isRaw ? 'fa-eye-slash' : 'fa-eye'}`;
  }
  function closeConfirm() {
    if (busy) return;
    pending = null; overlay.hidden = true; accept.disabled = cancel.disabled = false; schedule();
  }
  function reset() { cancelPin(); if (editPosition && (context().getCurrentChatId?.() ?? context().chatId) !== editPosition.contextId) releaseEditPosition(); removeMasks(); cancelInlineEdit(); restoreRaw(); clearSelection(); pending = null; overlay.hidden = panel.hidden = true; panelMode = null; toolbar.hidden = floating.hidden = true; schedule(); }
  let avoidanceTimer = 0, generationCheckTimer = 0;
  function placeToolbar(preferred, v, element = toolbar, selectedRects = []) {
    const bounds = element.getBoundingClientRect(), width = bounds.width, height = bounds.height;
    const origin = clampPoint(preferred.x, preferred.y, width, height, v);
    const searchRadius = Math.max(width, height) * 2;
    const obstacles = new Map(), seen = new Set(), queue = [origin];
    selectedRects.forEach((rect, index) => obstacles.set(index, rect));
    const overlap = (p, r) => Math.max(0, Math.min(p.x + width + 6, r.right) - Math.max(p.x - 6, r.left)) *
      Math.max(0, Math.min(p.y + height + 6, r.bottom) - Math.max(p.y - 6, r.top));
    let best = origin, bestArea = Infinity;
    // Hit-test only candidate button locations, never traverse chat text or
    // observe the message subtree. Stacked elements are included in the scan.
    for (let attempts = 0; queue.length && attempts < 48; attempts++) {
      queue.sort((a, b) => Math.hypot(a.x - origin.x, a.y - origin.y) - Math.hypot(b.x - origin.x, b.y - origin.y));
      const point = queue.shift(), key = `${point.x},${point.y}`;
      if (seen.has(key)) continue;
      seen.add(key);
      for (const dx of [1, width / 2, width - 1]) for (const dy of [1, height / 2, height - 1]) {
        for (const hit of doc.elementsFromPoint(point.x + dx, point.y + dy)) {
          if (hit.closest('#tsd-toolbar,#tsd-float,#tsd-confirm,#tsd-notice,#tsd-panel')) continue;
          for (let el = hit; el && el !== doc.body && el !== doc.documentElement; el = el.parentElement) {
            // The selected message's layout ancestors are not floating controls.
            if (picked?.area && el.contains(picked.area)) continue;
            if (el.matches('iframe,object,embed,video,audio,canvas') || el.closest('iframe,object,embed,video,audio,canvas')) break;
            const css = host.getComputedStyle(el);
            if (!/^(fixed|absolute|sticky)$/.test(css.position)) continue;
            const r = el.getBoundingClientRect();
            const interactive = el.matches('[role="toolbar"],[role="menu"],[role="dialog"],[role="listbox"],[aria-modal="true"],button,[class*="toolbar" i],[class*="popover" i],[class*="quick-reply" i]') ||
              !!el.querySelector('button,[role="button"],[role="menuitem"]');
            const embedded = el.matches('iframe,object,embed,video,audio,canvas') || !!el.closest('iframe,object,embed,video,audio,canvas');
            if (toolbarObstacleEligible({ interactive, embedded, position: css.position, visibility: css.visibility,
              opacity: css.opacity, width: r.width, height: r.height, viewportWidth: v.width, viewportHeight: v.height })) obstacles.set(el, r);
            break;
          }
        }
      }
      let area = 0;
      for (const r of obstacles.values()) area += overlap(point, r);
      if (area < bestArea) { bestArea = area; best = point; }
      if (!area) { best = point; break; }
      for (const r of obstacles.values()) {
        if (!overlap(point, r)) continue;
        for (const p of [{ x: point.x, y: r.top - height - 8 }, { x: point.x, y: r.bottom + 8 },
          { x: r.left - width - 8, y: point.y }, { x: r.right + 8, y: point.y }]) {
          const candidate = clampPoint(p.x, p.y, width, height, v);
          if (Math.hypot(candidate.x - origin.x, candidate.y - origin.y) <= searchRadius &&
              !seen.has(`${candidate.x},${candidate.y}`)) queue.push(candidate);
        }
      }
    }
    position(element, best);
  }
  function update() {
    frame = 0; host.clearTimeout(avoidanceTimer); avoidanceTimer = 0; host.clearTimeout(generationCheckTimer); generationCheckTimer = 0; if (disposed) return;
    try {
      renderMaskLayers();
      if (inlineEdit) { layoutOverlays(); toolbar.hidden = floating.hidden = true; return; }
      trash.hidden = !config.deleteEnabled; replace.hidden = !config.replaceEnabled; pencil.hidden = !config.editEnabled;
      eye.hidden = config.persistentEye;
      if (floating.parentElement?.classList.contains('captured-balls-container')) {
        // Restore can measure a hidden eye as 50px; match the collector's scale.
        const transform = host.getComputedStyle(floating).transform;
        const scale = transform === 'none' ? 1 : Math.hypot(new host.DOMMatrixReadOnly(transform).a, new host.DOMMatrixReadOnly(transform).b);
        const pixels = 34 / (scale || 1);
        const size = `${pixels}px`;
        if (floating.style.getPropertyValue('--tsd-captured-size') !== size) floating.style.setProperty('--tsd-captured-size', size);
        // The collector emits invalid "--3px" margins when enlarging a 28px ball.
        // Logical margins keep its scale and reserve the full visual footprint.
        const margin = `${(34 - pixels) / 2}px`;
        for (const property of ['margin-inline', 'margin-block']) {
          if (floating.style.getPropertyValue(property) !== margin) floating.style.setProperty(property, margin, 'important');
        }
      } else if (floating.style.getPropertyValue('--tsd-captured-size')) {
        floating.style.removeProperty('--tsd-captured-size');
        floating.style.removeProperty('margin-inline'); floating.style.removeProperty('margin-block');
      }
      if (pending || !panel.hidden) layoutOverlays();
      const isGenerating = generationActive();
      const nativeButtons = latestButtonGroupVisible();
      const waitingForNativeButtons = nativeButtons === null;
      const nativeButtonsHidden = nativeButtons === false;
      if (inlineEdit || isGenerating || nativeButtonsHidden || waitingForNativeButtons || busy || pending || !panel.hidden) {
        hiddenReason = isGenerating ? '生成锁定' : busy ? '提交中' : '面板打开'; toolbar.hidden = floating.hidden = true;
        if (panelMode === 'replace' && !busy) avoidanceTimer = host.setTimeout(schedule, 350);
        if ((isGenerating || nativeButtonsHidden || waitingForNativeButtons) && !disposed) generationCheckTimer = host.setTimeout(schedule, 250);
        return;
      }
      const maskSelection = readMaskSelection();
      picked = selectionDocument === doc ? readSelection() || maskSelection : maskSelection;
      if (head && (!head.area.isConnected || head.range.collapsed ||
          (picked && (picked.area !== head.area || picked.id !== head.id)))) cancelPin();
      paintPin();
      const maskOnly = !!picked?.maskOnly;
      pin.hidden = !config.pinEnabled || maskOnly;
      eye.hidden = config.persistentEye || maskOnly;
      trash.hidden = !config.deleteEnabled || maskOnly;
      replace.hidden = !config.replaceEnabled || maskOnly;
      pencil.hidden = !config.editEnabled || maskOnly;
      diagnosticButton.hidden = !maskOnly || selectionDocument === doc;
      maskButton.hidden = !maskSelection || !config.maskEnabled;
      clearMasksButton.hidden = !masks.size;
      hiddenReason = picked ? '显示' : '选区不在可操作正文'; updateError = null;
      toolbar.hidden = !picked || [eye, trash, replace, pencil, pin, maskButton, clearMasksButton].every(button => button.hidden);
      const s = host.getSelection();
      const hasSelection = s && !s.isCollapsed && s.rangeCount > 0;
      const target = config.persistentEye ? visibleFloor() : null;
      floating.hidden = config.persistentEye ? !raw && !target : !raw || !!hasSelection;
      if (!floating.hidden) setEyeState(floating, !!raw, true);
      if (picked) {
        const isRaw = rawViews.get(picked.id)?.preview === picked.area;
        if (!maskOnly) setEyeState(eye, isRaw);
        const tail = picked.range.cloneRange(); tail.collapse(false);
        let rect = tail.getBoundingClientRect();
        if (!rect.height) { const rects = picked.range.getClientRects(); rect = rects[rects.length - 1]; }
        if (rect && picked.owner && picked.owner !== doc) rect = hostRect(rect, picked.owner);
        if (!rect) { hiddenReason = '选区没有坐标'; toolbar.hidden = true; }
        const v = viewport();
        // A long revealed passage may put the tail several screens away.
        // Keep the toolbar by the visible start instead of scrolling to it.
        if (rect && rect.top > v.top + v.height) rect = visibleLine(picked.range, false) || rect;
        if (rect && (rect.bottom < v.top || rect.top > v.top + v.height)) { hiddenReason = '选区末尾在屏幕外'; toolbar.hidden = true; }
        if (!toolbar.hidden && rect) {
        const height = toolbar.getBoundingClientRect().height;
        const toolbarGap = selectionToolbarGap(config.iosSelectionAvoidance);
        const y = rect.bottom + 22 + height > v.top + v.height
          ? rect.top - height - 16 - toolbarGap : rect.bottom + 22 + toolbarGap;
        placeToolbar({ x: rect.right + 12, y }, v);
        }
      }
      if (!floating.hidden && !floatingManagedExternally()) {
        const v = viewport();
        const bounds = floating.getBoundingClientRect();
        if (config.persistentEye && !drag?.moved) {
          placePersistentEye(bounds, v);
        } else {
          floatPosition = clampPoint(floatPosition?.x ?? v.left + v.width - bounds.width - 16, floatPosition?.y ?? v.top + v.height / 2, bounds.width, bounds.height, v);
          position(floating, floatPosition);
        }
      }
      if (!notice.hidden) layoutNotice(viewport());
    } catch (e) { hiddenReason = '界面更新报错'; updateError = String(e); toolbar.hidden = floating.hidden = true; console.warn('[Selection Delete]', e); }
    // Other plugins may create or move their controls after selectionchange.
    // Recheck geometry only while our toolbar is visible.
    if ((!toolbar.hidden || config.persistentEye && !floating.hidden) && !disposed) avoidanceTimer = host.setTimeout(schedule, 350);
  }
  listen(diagnosticButton, 'click', async () => {
    const text = JSON.stringify(iframeDiagnostic(), null, 2);
    try {
      await host.navigator.clipboard.writeText(text);
      notify('iframe 诊断信息已复制，请发回给插件维护者。');
    } catch {
      const area = doc.createElement('textarea');
      area.value = text; area.setAttribute('readonly', '');
      area.style.cssText = 'position:fixed;left:-10000px;top:0;opacity:0';
      doc.body.append(area); area.select();
      const copied = doc.execCommand('copy'); area.remove();
      notify(copied ? 'iframe 诊断信息已复制，请发回给插件维护者。' : '复制失败，请截图当前工具栏并联系插件维护者。');
    }
  });
  function schedule() { if (!frame && !disposed) frame = host.requestAnimationFrame(update); }
  // Prevent toolbar pointer focus from collapsing the native text selection.
  listen(toolbar, 'pointerdown', e => e.preventDefault());
  listen(toolbar, 'mousedown', e => e.preventDefault());
  function cancelInlineEdit() {
    const edit = inlineEdit;
    if (!edit) return;
    edit.positionEvents?.abort();
    if (editPosition) {
      const rect = edit.frameSelection ? hostRect(edit.input.getBoundingClientRect(), edit.p.owner) : edit.input.getBoundingClientRect();
      editPosition.target = rect.bottom - viewport().top;
      editPosition.inRow = rect.bottom - editPosition.row.getBoundingClientRect().top;
      editPosition.closing = true;
    }
    inlineEdit = null;
    edit.restore?.();
    edit.editorStyle?.remove();
    edit.input.remove();
    editOrigin.remove();
    editOrigin.style.cssText = '';
    if (!edit.frameSelection) edit.container.replaceChildren(...edit.original);
    inlineActions.hidden = inlineFrame.hidden = true;
    clearSelection();
    if (editPosition) editPosition.changed(); else schedule();
  }
  listen(pencil, 'click', () => {
    if (!config.editEnabled) return;
    const p = captureEditableSelection();
    if (!p) return;
    if (p.frameSelection) {
      const input = p.owner.createElement('span');
      input.className = 'tsd-inline-input tsd-frame-inline-input'; input.contentEditable = 'plaintext-only';
      const selectedElement = p.range.commonAncestorContainer.nodeType === 1
        ? p.range.commonAncestorContainer
        : p.range.commonAncestorContainer.parentElement;
      if (selectedElement) {
        const computed = p.owner.defaultView.getComputedStyle(selectedElement);
        for (const property of ['color', '-webkit-text-fill-color', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'text-decoration', 'text-transform']) {
          const value = computed.getPropertyValue(property);
          if (value) input.style.setProperty(property, value, 'important');
        }
      }
      input.setAttribute('role', 'textbox'); input.setAttribute('aria-label', '编辑选中文字'); input.setAttribute('aria-multiline', 'true');
      const range = p.range.cloneRange();
      input.append(range.cloneContents());
      const original = range.extractContents();
      range.insertNode(input);
      const editorStyle = p.owner.createElement('style');
      editorStyle.textContent = '.tsd-frame-inline-input{display:inline!important;position:static!important;white-space:pre-wrap;outline:1.25px dashed currentColor!important;outline-offset:2px!important;border:0!important;background:transparent!important;box-shadow:none!important;padding:0!important;border-radius:4px;user-select:text!important;-webkit-user-select:text!important}';
      p.owner.head.append(editorStyle);
      const restore = () => {
        if (!input.parentNode) return;
        const first = original.firstChild, last = original.lastChild;
        input.replaceWith(original);
        if (first && last) { p.range.setStartBefore(first); p.range.setEndAfter(last); }
      };
      editOrigin.style.cssText = 'position:fixed!important;z-index:2147483002!important;inset:0 auto auto 0;width:0;height:0;overflow:visible;pointer-events:none;';
      doc.body.append(editOrigin);
      inlineEdit = { p, input, restore, editorStyle, frameSelection: true };
      beginEditPosition(p);
      const placeInput = () => {
        if (inlineEdit?.input !== input) return;
        layoutOverlays();
      };
      inlineEdit.placeInput = placeInput;
      inlineEdit.positionEvents = new host.AbortController();
      const positionOptions = { passive: true, capture: true, signal: inlineEdit.positionEvents.signal };
      doc.addEventListener('scroll', editViewportChanged, { ...positionOptions, capture: true });
      host.visualViewport?.addEventListener('scroll', editViewportChanged, positionOptions);
      host.visualViewport?.addEventListener('resize', editViewportChanged, positionOptions);
      editPosition?.align();
      doc.addEventListener('scroll', placeInput, positionOptions);
      p.owner.addEventListener('scroll', placeInput, positionOptions);
      p.owner.defaultView.addEventListener('scroll', placeInput, { passive: true, signal: inlineEdit.positionEvents.signal });
      p.owner.defaultView.addEventListener('resize', placeInput, { passive: true, signal: inlineEdit.positionEvents.signal });
      input.addEventListener('input', placeInput, { signal: inlineEdit.positionEvents.signal });
      input.addEventListener('keydown', e => {
        stopHorizontalNavigation(e);
        if (e.key === 'Escape' && !busy) { e.preventDefault(); cancelInlineEdit(); }
      }, { signal: inlineEdit.positionEvents.signal });
      inlineActions.hidden = false; toolbar.hidden = floating.hidden = true;
      input.focus({ preventScroll: true });
      const selection = p.owner.getSelection(), caret = p.owner.createRange();
      caret.selectNodeContents(input); caret.collapse(false); selection.removeAllRanges(); selection.addRange(caret);
      placeInput(); schedule(); return;
    }
    const range = p.range.cloneRange();
    const container = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
    const pathTo = node => {
      const path = [];
      while (node !== container) { path.unshift(Array.prototype.indexOf.call(node.parentNode.childNodes, node)); node = node.parentNode; }
      return path;
    };
    beginEditPosition(p);
    const startPath = pathTo(range.startContainer), endPath = pathTo(range.endContainer);
    const startOffset = range.startOffset, endOffset = range.endOffset;
    const original = [...container.childNodes];
    container.replaceChildren(...original.map(node => node.cloneNode(true)));
    const atPath = path => path.reduce((node, index) => node.childNodes[index], container);
    range.setStart(atPath(startPath), startOffset); range.setEnd(atPath(endPath), endOffset);
    const rawText = p.text.slice(p.start, p.end);
    const spacing = p.renderedText == null ? null : inlineSpacing(rawText, p.renderedText);
    const blockAt = node => {
      const element = node.nodeType === 1 ? node : node.parentElement;
      const block = element.closest('p,div');
      return block?.parentNode === container && host.getComputedStyle(block).display === 'block' ? block : null;
    };
    const first = blockAt(range.startContainer), last = blockAt(range.endContainer);
    range.deleteContents();
    // A cross-paragraph Range collapses between the two blocks. Put the
    // editor and trailing text on the same inline flow in the disposable clone.
    if (spacing && first && last && first !== last && first.parentNode === container && last.parentNode === container) {
      range.selectNodeContents(first);
      range.collapse(false);
      first.append(...last.childNodes);
      last.remove();
    }
    const input = doc.createElement('span');
    input.className = 'tsd-inline-input'; input.contentEditable = 'plaintext-only';
    input.setAttribute('role', 'textbox'); input.setAttribute('aria-label', '编辑选中文字'); input.setAttribute('aria-multiline', 'true');
    input.textContent = spacing?.display ?? rawText;
    const wrap = doc.createElement('span'); wrap.style.position = 'relative';
    wrap.append(input, editOrigin); range.insertNode(wrap);
    inlineEdit = { p, container, original, input, spacing };
    input.addEventListener('keydown', stopHorizontalNavigation);
    inlineActions.hidden = false; toolbar.hidden = floating.hidden = true;
    editPosition?.align();
    input.focus({ preventScroll: true });
    const selection = host.getSelection(), caret = doc.createRange();
    caret.selectNodeContents(input); caret.collapse(false); selection.removeAllRanges(); selection.addRange(caret);
    editPosition?.align(); layoutOverlays(); schedule();
  });
  listen(inlineActions, 'pointerdown', e => e.preventDefault());
  listen(inlineCancel, 'click', cancelInlineEdit);
  listen(doc, 'input', e => { if (inlineEdit?.input === e.target) schedule(); });
  listen(doc, 'keydown', e => {
    if (inlineEdit && e.key === 'Escape' && !busy) { e.preventDefault(); cancelInlineEdit(); }
  });
  listen(inlineSave, 'click', async () => {
    const edit = inlineEdit;
    if (!edit || blocked()) return;
    const p = edit.p;
    const originalText = p.frameSelection ? p.selected : p.text.slice(p.start, p.end);
    const typed = !p.frameSelection && !edit.input.childElementCount
      ? edit.input.textContent : edit.input.innerText.replace(/\r\n?/g, '\n');
    const value = edit.spacing?.read(typed) ?? typed;
    if (p.frameSelection) edit.restore?.();
    if (!sameSnapshot(p, snapshot(p.id))) {
      cancelInlineEdit(); notify('消息或聊天已变化，已取消编辑，请重新选择。'); return;
    }
    if (p.frameSelection) {
      const located = locateCaptured(p);
      const sourceArea = doc.querySelector(`.mes[mesid="${p.id}"] .mes_text`);
      if (!frameCaptureCurrent(p) || p.area !== sourceArea || !located || located.start !== p.start || located.end !== p.end) {
        cancelInlineEdit(); notify('内嵌内容已变化，已取消编辑，请重新选择。'); return;
      }
    }
    const position = editPosition;
    if (position && value !== originalText) position.saving = true;
    cancelInlineEdit();
    if (value === originalText) return;
    busy = true;
    try {
      await saveEditedMessage(p, p.text.slice(0, p.start) + value + p.text.slice(p.end), 'edit');
    } catch (error) { console.error('[Selection Helper]', error); notify('编辑或保存失败，请核对消息后再试。'); }
    finally { if (editPosition === position && position) { position.saving = false; position.changed(); } busy = false; schedule(); }
  });
  listen(eye, 'click', () => {
    removeMasks();
    const p = captureSelection();
    if (!p || blocked() || !sameSnapshot(p, snapshot(p.id)) || !frameCaptureCurrent(p)) { notify('消息已变化，请重新选择。'); schedule(); return; }
    if (rawViews.get(p.id)?.preview) { restoreRaw(p.id, true); schedule(); return; }
    const location = locateCaptured(p) || (!p.frameSelection && locateRenderedContext(p.area, p.range, p.text, 'preview'));
    openRawSelection(p, location);
  });
  function rawSelectionRange(text, location) {
    const { start, end, differences = [] } = location;
    const range = doc.createRange();
    if (!differences.length) {
      range.setStart(text.firstChild, start); range.setEnd(text.firstChild, end);
      return range;
    }
    // Only decorate the temporary preview. The native selection and all
    // subsequent edits still see the exact, contiguous source text.
    const source = text.textContent;
    const fragment = doc.createDocumentFragment();
    let cursor = 0, first, last;
    function append(stop, highlight) {
      if (stop <= cursor) return;
      const node = doc.createTextNode(source.slice(cursor, stop));
      if (highlight) {
        const span = doc.createElement('span'); span.className = 'tsd-source-diff';
        span.append(node); fragment.append(span);
      } else fragment.append(node);
      if (cursor <= start && start < stop) first = [node, start - cursor];
      if (cursor < end && end <= stop) last = [node, end - cursor];
      cursor = stop;
    }
    for (const [a, b] of differences) { append(a, false); append(b, true); }
    append(source.length, false);
    text.replaceChildren(fragment);
    range.setStart(...first); range.setEnd(...last);
    return range;
  }
  function openRawSelection(p, location, automatic = false) {
    const first = location && visibleLine(p.range, false);
    const end = !first;
    const line = first || (location && visibleLine(p.range, true));
    const readingPosition = line ? null : captureReadingPosition();
    restoreRaw();
    const text = showRaw(p);
    if (location && text.firstChild) {
      const range = rawSelectionRange(text, location);
      const selection = host.getSelection(); selection.removeAllRanges(); selection.addRange(range);
      if (location.differences?.length) raw.diffRange = range.cloneRange();
      if (line) {
        raw.reading = { original: p.range.cloneRange(), preview: range.cloneRange(), end };
        alignLine(text, range, end, line.top);
      } else preserveReadingPosition(readingPosition);
      if (automatic) notify(location.differences.length
        ? '已切换至原文，橙色标出差异。请核对选区后再次操作。'
        : '已切换至原文，请核对选区后再次操作。');
    } else {
      preserveReadingPosition(readingPosition);
      notify('已打开原文，无法确定原选区的位置，请重新选择。');
    }
    schedule();
  }
  listen(trash, 'click', () => {
    if (!config.deleteEnabled) return;
    const p = captureEditableSelection();
    if (!p) return;
    pending = p; preview.textContent = p.text.slice(p.start, p.end);
    if (!config.deleteConfirm) { commitDelete(); return; }
    overlay.hidden = false; toolbar.hidden = floating.hidden = true;
    layoutOverlays();
    // Focus only a button, never an input, so the keyboard stays closed.
    cancel.focus({ preventScroll: true });
  });
  listen(replace, 'click', () => {
    if (!config.replaceEnabled) return;
    const p = captureEditableSelection();
    if (!p) return;
    pending = p; openPanel('replace');
  });
  listen(cancel, 'click', closeConfirm);
  listen(overlay, 'click', e => { if (e.target === overlay) closeConfirm(); });
  listen(doc, 'keydown', e => {
    if (!panel.hidden) {
      if (e.key === 'Escape') { e.preventDefault(); closePanel(); }
      if (e.key === 'Tab' && panelMode === 'settings') {
        const controls = [...panel.querySelectorAll('button,input,textarea')].filter(el => !el.disabled && el.getClientRects().length);
        if (controls.length && (e.shiftKey ? doc.activeElement === controls[0] : doc.activeElement === controls.at(-1))) {
          e.preventDefault(); (e.shiftKey ? controls.at(-1) : controls[0]).focus();
        }
      }
      return;
    }
    if (!pending) return;
    if (e.key === 'Escape') { e.preventDefault(); closeConfirm(); }
    if (e.key === 'Tab') { e.preventDefault(); (doc.activeElement === cancel ? accept : cancel).focus(); }
  });
  async function commitDelete() {
    const p = pending;
    if (!p || busy) return;
    if (blocked() || !sameSnapshot(p, snapshot(p.id))) { closeConfirm(); notify('消息或聊天已变化，已取消删除，请重新选择。'); return; }
    const sourceArea = p.frameSelection ? doc.querySelector(`.mes[mesid="${p.id}"] .mes_text`) : p.area;
    const located = sourceArea?.isConnected && frameCaptureCurrent(p) && locateCaptured(p);
    if (p.range.toString() !== p.selected || !located || located.start !== p.start || located.end !== p.end) {
      closeConfirm(); notify('显示内容已变化，请重新选择，或点眼睛查看原文。'); return;
    }
    busy = true; accept.disabled = cancel.disabled = true;
    try {
      const next = deleteSlice(p.text, p.start, p.end);
      await saveEditedMessage(p, next, 'delete');
    } catch (e) { console.error('[Selection Delete]', e); notify('删除或保存失败，请核对消息并刷新后再试。'); }
    finally { busy = false; pending = null; overlay.hidden = true; accept.disabled = cancel.disabled = false; schedule(); }
  }
  listen(accept, 'click', commitDelete);
  function placePersistentEye(bounds, v) {
    const saved = config.eyePosition;
    const point = clampPoint(v.left + (saved?.x ?? v.width - bounds.width - 16),
      v.top + (saved?.y ?? v.height / 2), bounds.width, bounds.height, v);
    if (saved?.dock === 'left') point.x = v.left;
    if (saved?.dock === 'right') point.x = v.left + v.width - bounds.width;
    if (saved && saved.dock !== 'none') floating.dataset.dock = saved.dock;
    else delete floating.dataset.dock;
    position(floating, point);
  }
  listen(floating, 'pointerenter', e => {
    if (e.pointerType === 'mouse' && !floatingManagedExternally()) floating.classList.add('tsd-awake');
  });
  listen(floating, 'pointerleave', () => floating.classList.remove('tsd-awake'));
  listen(floating, 'transitionend', e => {
    if (e.propertyName === 'left') floating.classList.remove('tsd-settling');
  });
  listen(floating, 'pointerdown', e => {
    if (floatingManagedExternally()) { suppressClick = false; return; }
    if (e.button !== 0 || drag) return;
    floating.classList.remove('tsd-settling');
    e.preventDefault(); suppressClick = false;
    const rect = floating.getBoundingClientRect(); drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: rect.left, top: rect.top, moved: false };
    floating.setPointerCapture(e.pointerId);
  });
  listen(floating, 'pointermove', e => {
    if (floatingManagedExternally()) { drag = null; return; }
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.hypot(dx, dy) > 6) drag.moved = true;
    if (drag.moved) {
      delete floating.dataset.dock;
      const bounds = floating.getBoundingClientRect();
      floatPosition = clampPoint(drag.left + dx, drag.top + dy, bounds.width, bounds.height, viewport());
      position(floating, floatPosition);
    }
  });
  listen(floating, 'pointerup', e => {
    if (drag?.id !== e.pointerId) return;
    suppressClick = drag.moved;
    drag = null;
    if (!suppressClick || !config.persistentEye || floatingManagedExternally()) return;
    const v = viewport(), bounds = floating.getBoundingClientRect();
    const x = floatPosition.x - v.left, y = floatPosition.y - v.top;
    const dock = x <= 56 ? 'left' : v.width - x - bounds.width <= 56 ? 'right' : 'none';
    config.eyePosition = { x, y, dock };
    floating.classList.remove('tsd-awake');
    floating.classList.toggle('tsd-settling', dock !== 'none');
    placePersistentEye(bounds, v);
    floatPosition = null;
    saveConfig();
  });
  listen(floating, 'pointercancel', e => {
    if (drag?.id !== e.pointerId) return;
    drag = null; suppressClick = true; schedule();
  });
  listen(floating, 'click', () => {
    if (suppressClick) { suppressClick = false; return; }
    if (blocked() || pending || panelMode) return;
    removeMasks();
    if (!config.persistentEye) { restoreRaw(undefined, true); schedule(); return; }
    if (raw) { restoreRaw(undefined, true); schedule(); return; }
    const target = visibleFloor();
    if (!target) { schedule(); return; }
    if (rawViews.has(target.id)) { restoreRaw(target.id, true); schedule(); return; }
    const snap = snapshot(target.id);
    if (!snap || snap.editing) { notify('当前楼层暂时无法查看原文。'); schedule(); return; }
    const readingPosition = captureReadingPosition();
    showRaw({ ...snap, area: target.area });
    preserveReadingPosition(readingPosition);
    schedule();
  });
  listen(doc, 'selectionchange', () => {
    if (inlineEdit) return;
    const selection = doc.getSelection();
    // ::selection clips the tint during a drag. Retire the marks when the
    // selection ends without rewriting text nodes under the native handles.
    if (raw?.diffRange) {
      const current = selection?.rangeCount === 1 && !selection.isCollapsed ? selection.getRangeAt(0) : null;
      if (!current || !raw.preview.contains(current.commonAncestorContainer) ||
          current.compareBoundaryPoints(host.Range.END_TO_START, raw.diffRange) >= 0 ||
          current.compareBoundaryPoints(host.Range.START_TO_END, raw.diffRange) <= 0) {
        for (const span of raw.preview.querySelectorAll('.tsd-source-diff')) span.classList.remove('tsd-source-diff');
        raw.diffRange = null;
      }
    }
    if (selection && !selection.isCollapsed && selection.rangeCount) selectionDocument = doc;
    else if (selectionDocument === doc) selectionDocument = doc;
    protectEndpoints(); schedule();
  });
  listen(doc, 'scroll', () => { if (!inlineEdit) { endpointScrollAt = Date.now(); schedule(); } }, { capture: true, passive: true });
  const editViewportChanged = () => {
    if (inlineEdit?.frameSelection) { inlineEdit.placeInput?.(); editPosition?.changed(); }
    else if (editPosition) editPosition.changed();
    else schedule();
  };
  listen(host, 'resize', editViewportChanged);
  if (host.visualViewport) {
    listen(host.visualViewport, 'resize', editViewportChanged);
    listen(host.visualViewport, 'scroll', editViewportChanged);
  }
  const c = context();
  function onEvent(name, fn) {
    const event = c.eventTypes?.[name]; if (!event || !c.eventSource?.on) return;
    c.eventSource.on(event, fn); off.push(() => c.eventSource.removeListener(event, fn));
  }
  onEvent('GENERATION_STARTED', (type, options, dryRun) => {
    lastGenerationEvent = dryRun === true ? '试算开始（已忽略）' : '实际生成开始';
    reset();
  });
  // Slash commands may interrupt Generate() after STARTED and before this event.
  // Lock only after command processing has completed and real generation can proceed.
  onEvent('GENERATION_AFTER_COMMANDS', (type, options, dryRun) => {
    if (dryRun === true) return;
    generating = true;
  });
  onEvent('GENERATION_ENDED', () => { lastGenerationEvent = '生成结束'; generating = false; schedule(); });
  onEvent('GENERATION_STOPPED', () => { lastGenerationEvent = '生成停止'; generating = false; schedule(); });
  for (const name of ['CHAT_CHANGED', 'MESSAGE_SWIPED', 'MESSAGE_DELETED', 'MESSAGE_EDITED', 'MESSAGE_UPDATED']) onEvent(name, reset);
  function cleanup() {
    if (disposed) return;
    cancelPin(); removeMasks(); host.clearInterval(frameScanTimer);
    for (const { svg } of maskLayers.values()) svg.remove(); maskLayers.clear();
    for (const release of frameDocuments.values()) release(); frameDocuments.clear();
    releaseEditPosition(); cancelInlineEdit(); editOrigin.remove();
    disposed = true; restoreRaw(); off.forEach(fn => { try { fn(); } catch {} }); nodes.forEach(el => el.remove());
    host.cancelAnimationFrame(frame); host.clearTimeout(noticeTimer); host.clearTimeout(avoidanceTimer); host.clearTimeout(generationCheckTimer);
  }
  cleanup.repair = function (resume = false) {
    if (disposed || !doc.body) return;
    let repaired = false;
    for (const node of nodes) {
      // A collector may legitimately reparent the eye; only repair detached eyes.
      if (node === floating && node.isConnected) continue;
      if (node.parentNode !== doc.body) { doc.body.append(node); repaired = true; }
    }
    if (repaired || resume) {
      host.cancelAnimationFrame(frame); frame = 0;
      schedule();
      if (repaired) status('mounted');
    }
  };
  cleanup.inspect = () => ({ reason: hiddenReason, generating, busy, pending: !!pending, hidden: toolbar.hidden,
    framePending: !!frame, lastGenerationEvent, error: updateError, iframe: iframeDiagnostic() });
  listen(doc, 'visibilitychange', schedule);
  void checkUpdates();
  schedule();
  return cleanup;
  }
}
