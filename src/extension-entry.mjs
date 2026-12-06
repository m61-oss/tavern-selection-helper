import { runSelectionHelper } from './core.mjs';
import { createNativeAdapter } from './native-adapter.mjs';

const context = () => window.SillyTavern.getContext();
runSelectionHelper({
  kind: 'extension',
  ...createNativeAdapter(context),
  registerSettings(open) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'menu_button';
    button.id = 'm61-selection-helper-settings';
    button.textContent = '选中文字助手设置';
    button.addEventListener('click', open);
    const mount = () => {
      const target = document.querySelector('#extensions_settings2, #extensions_settings');
      if (target && button.parentNode !== target) target.append(button);
    };
    const observer = new MutationObserver(mount);
    observer.observe(document.body, { childList: true, subtree: true });
    mount();
    return () => { observer.disconnect(); button.remove(); };
  },
  openUpdateManager() {
    const button = document.getElementById('extensions_details');
    if (button) button.click();
    window.toastr?.info('请在酒馆扩展管理中更新选中文字助手，更新后刷新页面生效。');
  },
});
