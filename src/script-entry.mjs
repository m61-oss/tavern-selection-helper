import { runSelectionHelper } from './core.mjs';

const settingsName = '选中文字助手设置';
function setScriptQr(enabled) {
  try {
    const update = buttons => {
      const found = buttons.some(button => button.name === settingsName);
      if (!found && enabled) return [...buttons, { name: settingsName, visible: true }];
      return buttons.map(button => button.name === settingsName ? { ...button, visible: enabled } : button);
    };
    if (typeof updateScriptButtonsWith === 'function') updateScriptButtonsWith(update);
    else if (typeof getScriptButtons === 'function' && typeof replaceScriptButtons === 'function') {
      replaceScriptButtons(update(getScriptButtons()));
    } else if (enabled && typeof appendInexistentScriptButtons === 'function') {
      appendInexistentScriptButtons([{ name: settingsName, visible: true }]);
    } else if (!enabled) return false;
    return true;
  } catch (error) {
    console.warn('[Selection Helper] Script QR update failed', error);
    return false;
  }
}

runSelectionHelper({
  kind: 'script',
  get getChatMessages() { return typeof getChatMessages === 'function' ? getChatMessages : undefined; },
  get setChatMessages() { return typeof setChatMessages === 'function' ? setChatMessages : undefined; },
  get getVariables() { return typeof getVariables === 'function' ? getVariables : undefined; },
  get replaceVariables() { return typeof replaceVariables === 'function' ? replaceVariables : undefined; },
  setScriptQr,
  registerSettings(open) {
    if (typeof eventOn !== 'function' || typeof getButtonEvent !== 'function') return;
    const subscription = eventOn(getButtonEvent(settingsName), open);
    return () => subscription?.stop?.();
  },
});
