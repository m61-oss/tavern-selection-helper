export function createNativeAdapter(context) {
  return {
    getChatMessages(id) {
      const message = context().chat[id];
      return message ? [{ message_id: id, message: message.mes }] : [];
    },
    async setChatMessages(changes) {
      const ctx = context();
      if (typeof ctx.updateMessageBlock !== 'function' || typeof ctx.saveChat !== 'function') {
        throw new Error('当前酒馆缺少原生消息保存接口，请更新酒馆。');
      }
      for (const { message_id: id, message } of changes) {
        if (!Number.isInteger(id) || !ctx.chat[id] || typeof message !== 'string') throw new Error('Invalid message');
      }
      if (changes.length && ctx.chatMetadata) ctx.chatMetadata.tainted = true;
      for (const { message_id: id, message } of changes) {
        const row = ctx.chat[id];
        row.mes = message;
        if (Array.isArray(row.swipes)) row.swipes[row.swipe_id ?? 0] = message;
        if (ctx.eventTypes?.MESSAGE_EDITED) await ctx.eventSource.emit(ctx.eventTypes.MESSAGE_EDITED, id);
        ctx.updateMessageBlock(id, row);
        if (ctx.eventTypes?.MESSAGE_UPDATED) await ctx.eventSource.emit(ctx.eventTypes.MESSAGE_UPDATED, id);
      }
      await ctx.saveChat();
    },
  };
}
