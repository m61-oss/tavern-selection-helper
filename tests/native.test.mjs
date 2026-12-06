import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

test('native adapter is available independently of Tavern Helper', async () => {
  assert.ok(existsSync(new URL('../src/native-adapter.mjs', import.meta.url)), 'native adapter is missing');
  const { createNativeAdapter } = await import('../src/native-adapter.mjs');
  const events = [], renders = [];
  let saves = 0;
  const message = { mes: 'second', swipe_id: 1, swipes: ['first', 'second'] };
  const context = {
    chat: [message], chatMetadata: {}, updateMessageBlock: (id, row) => renders.push([id, row.mes]),
    eventTypes: { MESSAGE_EDITED: 'edited', MESSAGE_UPDATED: 'updated' },
    eventSource: { emit: async (...args) => events.push(args) },
    saveChat: async () => { saves++; },
  };
  const adapter = createNativeAdapter(() => context);
  assert.equal(adapter.getChatMessages(0)[0].message, 'second');
  await adapter.setChatMessages([{ message_id: 0, message: 'changed' }]);
  assert.equal(message.mes, 'changed');
  assert.equal(context.chatMetadata.tainted, true, 'editing a pristine greeting must mark the chat as edited');
  assert.deepEqual(message.swipes, ['first', 'changed']);
  assert.deepEqual(renders, [[0, 'changed']]);
  assert.deepEqual(events, [['edited', 0], ['updated', 0]]);
  assert.equal(saves, 1);
  await assert.rejects(adapter.setChatMessages([{ message_id: 9, message: 'lost' }]), /message/i);
  assert.equal(saves, 1);
});
