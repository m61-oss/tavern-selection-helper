import { runSelectionHelper } from './core.mjs';

runSelectionHelper({
  kind: 'script',
  get getChatMessages() { return typeof getChatMessages === 'function' ? getChatMessages : undefined; },
  get setChatMessages() { return typeof setChatMessages === 'function' ? setChatMessages : undefined; },
  get getVariables() { return typeof getVariables === 'function' ? getVariables : undefined; },
  get replaceVariables() { return typeof replaceVariables === 'function' ? replaceVariables : undefined; },
  get appendInexistentScriptButtons() { return typeof appendInexistentScriptButtons === 'function' ? appendInexistentScriptButtons : undefined; },
  get eventOn() { return typeof eventOn === 'function' ? eventOn : undefined; },
  get getButtonEvent() { return typeof getButtonEvent === 'function' ? getButtonEvent : undefined; },
});
