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
    const button = document.createElement('div');
    button.setAttribute('role', 'button');
    button.tabIndex = 0;
    button.className = 'qr--button menu_button interactable';
    button.id = 'm61-selection-helper-settings';
    button.textContent = '选中文字助手设置';
    button.addEventListener('pointerdown', event => event.preventDefault());
    button.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); open(); });
    button.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); button.click(); }
    });
    const group = document.createElement('div');
    group.className = 'qr--buttons flex gap-[5px]';
    group.style.display = 'flex';
    group.style.gap = '5px';
    group.id = 'm61-selection-helper-qr';
    group.addEventListener('click', event => {
      if (event.target === group) open();
    });
    const registry = window.qrAssistantExtensionApi ||= [];
    const registration = { dom_id: group.id, group_name: '选中文字助手', button_name: '选中文字助手设置' };
    registry.push(registration);
    let fallback = null, ownedHolder = null;
    function removeEmptyHolder() {
      if (ownedHolder && !ownedHolder.childNodes.length) {
        ownedHolder.remove();
        ownedHolder = null;
      }
    }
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
      let holder = bar;
      if (combined) {
        holder = [...bar.children].find(row => row !== group && !row.id && row.classList.contains('qr--buttons'));
        if (!holder) {
          holder = document.createElement('div'); holder.className = 'qr--buttons';
          removeEmptyHolder();
          ownedHolder = holder;
          bar.append(holder);
        }
      }
      if (button.parentNode !== group) group.append(button);
      if (group.parentNode !== holder) holder.append(group);
      removeEmptyHolder();
      if (fallback && fallback !== bar && !fallback.children.length) fallback.remove();
    };
    const observer = new MutationObserver(mount);
    observer.observe(document.body, { childList: true, subtree: true });
    mount();
    return () => {
      observer.disconnect(); button.remove(); group.remove(); removeEmptyHolder();
      const index = registry.indexOf(registration);
      if (index >= 0) registry.splice(index, 1);
      if (fallback && !fallback.children.length) fallback.remove();
    };
  },
});
