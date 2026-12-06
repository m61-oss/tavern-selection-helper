export function createExtensionUpdater(options) {
  const folder = decodeURIComponent(new URL(options.moduleUrl).pathname.match(/\/third-party\/([^/]+)\//)?.[1] || '');
  const state = { available: false, updated: false, version: '', source: '', branch: '', busy: false };
  let pending = null, checkedAt = 0;
  async function request(action) {
    if (!folder) throw new Error('无法识别插件安装目录。');
    const types = await options.getExtensionTypes();
    const scope = types[`third-party/${folder}`] ?? types[folder];
    if (scope !== 'local' && scope !== 'global') throw new Error('无法识别插件安装范围，请稍后重试。');
    const response = await options.fetch(`/api/extensions/${action}`, {
      method: 'POST',
      headers: { ...options.getHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ extensionName: `/${folder}`, global: scope === 'global' }),
      signal: AbortSignal.timeout(action === 'update' ? 120000 : 20000),
    });
    if (!response.ok) throw new Error(`${action === 'update' ? '更新失败' : '检查更新失败'}（${response.status}），请稍后重试。`);
    const data = await response.json();
    if (typeof data.isUpToDate !== 'boolean') throw new Error('宿主返回了无法识别的更新结果。');
    return data;
  }
  async function loadRemoteInfo(data) {
    const repository = String(data.remoteUrl || '').match(/^(?:https:\/\/github\.com\/|git@github\.com:)([^/]+)\/([^/]+?)(?:\.git)?\/?$/);
    if (!repository || !state.branch) return;
    const base = `https://raw.githubusercontent.com/${repository[1]}/${repository[2]}/${encodeURIComponent(state.branch)}`;
    try {
      const response = await options.fetch(`${base}/selection-helper.js`, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
      if (!response.ok) return;
      const source = await response.text();
      const version = source.match(/^\/\* 选中文字助手 v([\w.+-]+) \| by M61/)?.[1];
      if (version) { state.version = version; state.source = source; }
    } catch { /* Optional release notes must not prevent native updates. */ }
  }
  function run(action) {
    state.busy = true;
    pending = (async () => {
      try {
        const data = await request(action);
        if (action === 'update') { state.updated = true; state.available = false; }
        else {
          state.available = !data.isUpToDate;
          state.branch = data.currentBranchName || '';
          state.version = ''; state.source = '';
          checkedAt = Date.now();
          await loadRemoteInfo(data);
        }
        return { ...state };
      } finally { state.busy = false; pending = null; }
    })();
    return pending;
  }
  return {
    get state() { return { ...state }; },
    check(force = false) {
      if (pending) return pending;
      if (state.updated || (!force && checkedAt && Date.now() - checkedAt < 30 * 60 * 1000)) return Promise.resolve({ ...state });
      return run('version');
    },
    async update() {
      while (pending) await pending;
      if (state.updated || !state.available) return { ...state };
      return run('update');
    },
  };
}
