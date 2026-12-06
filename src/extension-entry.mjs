import { runSelectionHelper } from './core.mjs';
import { createNativeAdapter } from './native-adapter.mjs';
import { createExtensionUpdater } from './extension-updater.mjs';

const context = () => window.SillyTavern.getContext();
runSelectionHelper({
  kind: 'extension',
  ...createNativeAdapter(context),
  updater: createExtensionUpdater({
    moduleUrl: import.meta.url,
    getExtensionTypes: async () => (await import('/scripts/extensions.js')).extensionTypes,
    getHeaders: () => context().getRequestHeaders(),
    fetch: (...args) => window.fetch(...args),
  }),
  registerSettings(open) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'qr--button menu_button interactable';
    button.id = 'm61-selection-helper-settings';
    button.textContent = '选中文字助手设置';
    button.addEventListener('pointerdown', event => event.preventDefault());
    button.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); open(); });
    const group = document.createElement('div');
    group.className = 'qr--buttons flex-container flexGap5';
    group.id = 'm61-selection-helper-qr';
    let fallback = null;
    const mount = () => {
      const form = document.querySelector('#send_form');
      if (!form) return;
      const bars = [...form.querySelectorAll('[id="qr--bar"]')];
      let bar = bars.find(row => row !== fallback) || bars[0];
      if (!bar) {
        fallback = document.createElement('div');
        fallback.id = 'qr--bar';
        fallback.className = 'flex-container flexGap5';
        form.prepend(fallback); bar = fallback;
      }
      const combined = context().extensionSettings?.quickReplyV2?.isCombined;
      const holder = combined && [...bar.children].find(row => row !== group && row.classList.contains('qr--buttons'));
      if (holder) {
        if (button.parentNode !== holder) holder.append(button);
        group.remove();
      } else {
        if (button.parentNode !== group) group.append(button);
        if (group.parentNode !== bar) bar.append(group);
      }
      if (fallback && fallback !== bar && !fallback.children.length) fallback.remove();
    };
    const observer = new MutationObserver(mount);
    observer.observe(document.body, { childList: true, subtree: true });
    mount();
    return () => {
      observer.disconnect(); button.remove(); group.remove();
      if (fallback && !fallback.children.length) fallback.remove();
    };
  },
});
