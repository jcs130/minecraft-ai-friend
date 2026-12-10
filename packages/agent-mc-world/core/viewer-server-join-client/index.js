/* A deferred, standalone viewer asset. Uses the selected viewer's public health route. */
(() => {
  const query = new URLSearchParams(window.location.search);
  if (query.get('clean') === '1' || query.get('photo') === '1' || /\/photo\/?$/u.test(window.location.pathname)
    || document.getElementById('viewer-server-join')) return;

  const badge = document.createElement('div');
  badge.id = 'viewer-server-join';
  badge.hidden = true;
  badge.setAttribute('role', 'status');
  badge.setAttribute('aria-label', '服务器加入信息');
  badge.setAttribute('title', '点击复制服务器地址');
  const title = document.createElement('span');
  const endpoint = document.createElement('code');
  endpoint.setAttribute('dir', 'ltr');
  badge.append(title, endpoint);
  document.body.append(badge);

  let copiedTimer;
  if (typeof badge.addEventListener === 'function') {
    badge.addEventListener('click', () => {
      const value = endpoint.textContent || '';
      if (!value || !window.navigator?.clipboard?.writeText) return;
      void window.navigator.clipboard.writeText(value).then(() => {
        badge.setAttribute('data-copied', 'true');
        window.clearTimeout(copiedTimer);
        copiedTimer = window.setTimeout(() => badge.removeAttribute?.('data-copied'), 1600);
      }).catch(() => {});
    });
  }

  const healthUrl = new URL('healthz', document.currentScript?.src || document.baseURI);
  let generation = 0;
  let timer;
  let request;
  function render(health) {
    const { title: name, address, port } = health?.serverJoin ?? {};
    const available = health?.ok === true && typeof address === 'string'
      && /^[a-z0-9.:-]{1,253}$/iu.test(address)
      && Number.isInteger(port) && port >= 1 && port <= 65535;
    const host = available && address.includes(':') ? `[${address}]` : address;
    const label = available ? (typeof name === 'string' && name.trim().slice(0, 96) || '加入服务器') : '';
    const value = available ? `${host}:${port}` : '';
    if (title.textContent !== label) title.textContent = label;
    if (endpoint.textContent !== value) endpoint.textContent = value;
    badge.hidden = !available;
  }
  async function refresh() {
    const lease = generation;
    const active = new AbortController();
    request = active;
    const deadline = window.setTimeout(() => active.abort(), 2500);
    let health = null;
    try {
      const response = await window.fetch(healthUrl, { cache: 'no-store', signal: active.signal });
      if (response.ok) health = await response.json();
    } catch { /* A disconnected or older viewer may not provide join data. */ }
    finally {
      window.clearTimeout(deadline);
      if (request === active) request = null;
    }
    if (lease !== generation) return;
    render(window.navigator.onLine === false ? null : health);
    timer = window.setTimeout(() => void refresh(), 3000);
  }
  window.addEventListener('offline', () => render(null));
  window.addEventListener('pagehide', () => {
    generation += 1;
    window.clearTimeout(timer);
    window.clearTimeout(copiedTimer);
    request?.abort();
    render(null);
  });
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    void refresh();
  });
  void refresh();
})();
