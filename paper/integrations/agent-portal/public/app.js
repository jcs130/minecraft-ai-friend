'use strict';

const state = { session: null, summary: null, roster: [], authorized: [], account: null, credentials: [], owners: [], view: 'home', filter: 'all', query: '', detail: null, detailTab: 'summary', error: null,
  growth: [], growthError: false, growthSort: 'rank', events: [], eventPage: 1, eventPages: 1, eventKind: 'all', eventError: false, channels: [], selectedChannel: null, site: null, gameCapabilities: null, accountJob: null, accountJobs: [], profile: null, photos: [], agentInvites: [] };
let authRevision = 0;
let privateRevision = 0;
let routeRevision = 0;
let liveFullscreen = null;
Object.assign(state,{eventPlayer:'',eventDay:'',photoPage:1,photoPages:1,photoAuthor:'',photoManagement:null,photoManagePage:1,archivePage:1,archiveAuthor:'',archives:null,liveMessages:[]});
function setSession(session) {
  authRevision++;
  if (state.session?.owner?.id !== session?.owner?.id) {
    state.selectedChannel = null; state.accountJob = null; state.accountJobs = []; state.profile = null; state.appearance = null; state.agentInvites = [];
    clearPrivatePhotos();
    // Do not leave a previous owner's private channel title on a shared phone.
    state.channels = state.channels.filter(channel => channel.visibility === 'public').map(channel => ({ ...channel, isOwn: false, canManage: false, canManagePublic: false }));
    window.QdMemories?.clearPrivate();
  }
  state.session = session;
}
function clearPrivatePhotos(){state.photoManagement=null;state.photoManagePage=1;if(modal?.querySelector('[data-private-photo-preview]')){modal.close();modal.replaceChildren();}}
const app = document.querySelector('#app');
const modal = document.querySelector('#modal');
const detail = document.querySelector('#detail');
const svg = (body, extra = '') => `<svg class="icon ${extra}" viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
const icons = {
  grid: svg('<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>'),
  users: svg('<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2M17 5a3 3 0 0 1 0 6m2 9v-2a5 5 0 0 0-3-4"/>'),
  box: svg('<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 5v9l9 5 9-5V8M12 13v9M7 5.8l9 5"/>'),
  plug: svg('<path d="m7 3 0 5m10-5v5M5 8h14v3a7 7 0 0 1-14 0V8m7 10v4"/>'),
  settings: svg('<circle cx="12" cy="12" r="3"/><path d="m9 3 6 0 1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1 1-3Z"/>'),
  server: svg('<rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M7 6.5h.01M7 17.5h.01M12 6.5h5M12 17.5h5"/>'),
  book: svg('<path d="M12 5v16m0-16C8 2 5 3 2 4v15c4-1 7-1 10 2m0-16c4-3 7-2 10-1v15c-4-1-7-1-10 2"/>'),
  arrow: svg('<path d="M5 12h14m-5-5 5 5-5 5"/>'),
  chevron: svg('<path d="m9 5 7 7-7 7"/>'),
  down: svg('<path d="m6 9 6 6 6-6"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  search: svg('<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>'),
  logout: svg('<path d="M9 4H4v16h5M10 12h12m-5-5 5 5-5 5"/>'),
  lock: svg('<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 15v2"/>'),
  shield: svg('<path d="m12 3 8 3v7c0 4-4 7-8 9-4-2-8-5-8-9V6l8-3Z"/><path d="m8 12 3 3 5-6"/>'),
  clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  refresh: svg('<path d="M20 7v5h-5M4 17v-5h5M6 6a8 8 0 0 1 13 3M18 18a8 8 0 0 1-13-3"/>'),
  close: svg('<path d="m6 6 12 12M6 18 18 6"/>'),
  check: svg('<path d="m5 12 4 4L19 6"/>'),
  eye: svg('<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>'),
  mountain: svg('<path d="m2 20 8-15 5 9 3-5 5 11H2Zm5-10 3 3 3-3"/>'),
  heart: svg('<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z"/>'),
  star: svg('<path d="m12 2 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1 3-6Z"/>'),
  leaf: svg('<path d="M20 3C7 2 2 8 5 15s16 5 15-12ZM4 21l11-11"/>'),
  menu: svg('<path d="M4 6h16M4 12h16M4 18h16"/>'),
  download: svg('<path d="M12 3v12m-4-4 4 4 4-4M4 16v5h16v-5"/>'),
  monitor: svg('<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>'),
  key: svg('<circle cx="8" cy="8" r="5"/><path d="m12 12 9 9m-3-3 3-3m-6 0 3-3"/>'),
  info: svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>'),
  link: svg('<path d="m10 13 4-4M8 15l-2 2a4 4 0 0 1-6-6l6-6a4 4 0 0 1 6 0m4 4 2-2a4 4 0 0 1 6 6l-6 6a4 4 0 0 1-6 0"/>')
};
const titles = { home: '世界首页', archives: '公共档案馆', challenges: '挑战战报', memories: '共同回忆', gallery: '相机展廊', overview: '世界概览', agents: '角色账号', growth: '冒险成长榜', events: '世界动态', live: '直播间', inventory: '背包与进度', connections: '连接中心', account: '账号与权限', help: '帮助与接入' };
titles.events='世界足迹';titles.archives='公共档案馆';
const kindNames = { agent: 'Agent', observer: '观战账号', player: '玩家', admin: '管理身份' };
const e = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const onlineCountKnown = summary => summary?.online === true && Number.isSafeInteger(summary.playersOnline) && summary.playersOnline >= 0;
const number = (value, digits = 0) => value == null || !Number.isFinite(Number(value)) ? '—' : Number(value).toLocaleString('zh-CN', { maximumFractionDigits: digits });
const date = (value, full = false) => value ? new Date(value).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', ...(full ? { year: 'numeric' } : {}) }) : '暂无记录';
const time = value => value ? new Date(value).toLocaleTimeString('zh-CN', { hour12: false }) : '等待更新';
const safeName = value => e(String(value ?? '—').slice(0, 120));
const owner = () => state.session?.owner;
const isAdmin = () => owner()?.role === 'admin';
const typeTag = agent => `<span class="tag ${e(agent.kind)}">${kindNames[agent.kind] || '角色'}</span>`;
const statusTag = agent => `<span class="status ${agent.online === true ? '' : agent.online === false ? 'offline' : 'unknown'}"><i class="dot"></i>${agent.online === true ? '在线' : agent.online === false ? '离线' : '待确认'}</span>`;
function avatar(agent) {
  const name = typeof agent === 'string' ? agent : agent.name;
  const color = /cormy/i.test(name) ? 'blue' : /goddess/i.test(name) ? 'gold' : /eye|micro/i.test(name) ? 'purple' : '';
  const initials = name.replace(/^ag_/, '').replace(/[._]/g, '').slice(0, 2).toUpperCase() || 'AG';
  return /^\.?[A-Za-z0-9_]{1,16}$/.test(name) ? `<img class="avatar ${color}" src="/api/v1/avatars/${encodeURIComponent(name)}" alt="" style="object-fit:cover;object-position:50% 20%">` : `<span class="avatar ${color}" aria-hidden="true">${e(initials)}</span>`;
}
function notice(message, type = '') { return `<div class="notice ${type}">${icons.info}<p>${message}</p></div>`; }
function empty(title, description, action = '', icon = 'lock') { return `<div class="empty">${icons[icon]}<h2>${title}</h2><p>${description}</p>${action}</div>`; }
const button = (action, label, icon = '', classes = '', data = '') => `<button type="button" class="btn ${classes}" data-action="${action}" ${data}>${icon ? icons[icon] : ''}${label}</button>`;
const routeButton = (view, label, icon = '', classes = '') => button('route', label, icon, classes, `data-view="${view}"`);
function newRequestId() {
  // LAN HTTP is not a secure context on phones: randomUUID and clipboard may
  // be absent, while getRandomValues remains available. Never use Math.random.
  if (typeof globalThis.crypto?.randomUUID === 'function') return crypto.randomUUID();
  const bytes = new Uint8Array(16); crypto.getRandomValues(bytes);
  bytes[6] = bytes[6] & 15 | 64; bytes[8] = bytes[8] & 63 | 128;
  const value = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return [value.slice(0, 8), value.slice(8, 12), value.slice(12, 16), value.slice(16, 20), value.slice(20)].join('-');
}

let pollNotBefore = 0;
async function api(url, options = {}) {
  const headers = { ...options.headers };
  if (options.method && options.method !== 'GET') { headers['Content-Type'] ||= 'application/json'; headers['X-CSRF-Token'] = state.session?.csrfToken || ''; }
  const response = await fetch('/api/v1' + url, { credentials: 'same-origin', ...options, headers });
  let data;
  try { data = await response.json(); } catch { throw new Error('服务响应不完整，请稍后重试'); }
  if (!response.ok) {
    const error = new Error(data.error?.message || '请求未完成'); error.reason = data.error?.reason; error.status = response.status;
    if (response.status === 429) {
      const seconds = Number(response.headers.get('Retry-After') || data.error?.retryAfterSeconds);
      pollNotBefore = Math.max(pollNotBefore, Date.now() + Math.min(300, Math.max(1, Number.isFinite(seconds) && seconds > 0 ? seconds : 15)) * 1000);
    }
    throw error;
  }
  return data;
}
let toastTimer;
function toast(message, error = false) {
  const element = document.querySelector('#toast'); element.textContent = message;
  element.className = 'show' + (error ? ' error' : ''); clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { element.className = ''; }, 4500);
}
function setView(view) { location.hash = titles[view] ? view : 'home'; }
function siteHeader() {
  const link = (view, label = titles[view]) => `<a href="#${view}" ${state.view === view ? 'aria-current="page"' : ''}>${e(label)}</a>`;
  const currentOwner = owner();
  const account = currentOwner ? `<details class="site-nav-group site-account-menu"><summary>${icons.users}<span>${e(currentOwner.username)}</span>${icons.down}</summary><div class="site-nav-popover">${link('account', '我的账号')}<a href="/companion.html">我的伙伴</a>${link('agents', '角色管理')}${link('inventory', '背包与进度')}${link('connections', '接入与授权')}${isAdmin()?'<a href="/npc-admin.html">智能居民管理</a>':''}</div></details>` : button(state.session?.canSetup ? 'setup' : 'login', '登录 / 注册', 'users', 'home-login');
  return window.QdSite.header({ view: state.view, account, local: true });
}
function render() {
  window.QdHosting?.dispose();
  const openSections = new Set([...app.querySelectorAll('details[data-preserve-section][open]')].map(node => node.dataset.preserveSection));
  liveFullscreen?.dispose(); liveFullscreen = null;
  removeWorldFrame(); worldLastRenew = 0;
  if (liveObjectUrl) { URL.revokeObjectURL(liveObjectUrl); liveObjectUrl = null; }
  window.QdMemories?.route();
  if (state.view === 'home') { app.innerHTML = homePage(); return; }
  const online = state.summary?.online === true;
  app.innerHTML = `<div class="layout site-layout">${siteHeader()}
    <div class="content">${window.QdSite.sectionNav(state.view, { local: true, music: !!state.site?.music?.enabled })}<div class="topbar"><div class="breadcrumb"><a href="#home">千灯纪</a><span>/</span><strong>${titles[state.view]}</strong></div><div class="top-right"><button class="search-trigger" data-action="search">${icons.search}<span>搜索角色账号</span><kbd>/</kbd></button><span class="online-badge"><i class="dot ${online ? '' : 'unknown'}"></i>${online ? '世界运行中' : '状态暂未确认'}</span><button class="close" data-action="refresh" aria-label="刷新服务器数据">${icons.refresh}</button></div></div>
    <main id="main" tabindex="-1">${page()}</main></div>
  </div>`;
  for (const node of app.querySelectorAll('details[data-preserve-section]')) node.open = openSections.has(node.dataset.preserveSection);
  const screen=document.querySelector('[data-world-screen]');
  if(screen&&window.QdViewerFullscreen){
    const expand=document.createElement('button');expand.type='button';expand.className='live-expand-button';expand.dataset.worldFullscreen='';screen.append(expand);
    liveFullscreen=window.QdViewerFullscreen.install({document,window,root:screen,button:expand});
  }
  const dialogue=document.querySelector('[data-live-dialogue] .live-dialogue-list');
  if(dialogue)dialogue.scrollTop=dialogue.scrollHeight;
  window.QdHosting?.mount({api,state,root:document.getElementById('main')});
}
function heading(title, description, actions = '', eyebrow = 'QIANDENGJI / AGENT WORLD') {
  return `<div class="page-heading"><div><div class="eyebrow">${eyebrow}</div><h1>${title}</h1><p>${description}</p></div><div class="heading-actions">${actions}</div></div>`;
}
function footer() {
  return `<footer class="footer"><span>${icons.shield}账号归属独立管理 · 网站账号与游戏账号分开</span><span><i class="dot ${state.error ? 'unknown' : ''}"></i>${state.error ? e(state.error) : `服务器状态更新于 ${time(state.summary?.observedAt)}`} ${button('refresh', '刷新', '', 'small ghost')}</span></footer>`;
}
function page() {
  const pages = { overview, agentsPage, inventoryPage, connectionsPage, accountPage, helpPage };
  const fn = { archives:archivesPage, challenges: () => window.QdChallenges?.page() || '', memories: () => window.QdMemories?.page() || '', gallery: galleryPage, overview: pages.overview, agents: pages.agentsPage, growth: growthPage, events: eventsPage, live: livePage, inventory: pages.inventoryPage, connections: pages.connectionsPage, account: pages.accountPage, help: pages.helpPage }[state.view];
  return (fn || overview)() + footer();
}
function landscape() {
  return `<svg class="hero-scene" viewBox="0 0 600 240" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="#263d36"/><stop offset="1" stop-color="#526446"/></linearGradient><linearGradient id="hill" x2="0" y2="1"><stop stop-color="#536b47"/><stop offset="1" stop-color="#1e352d"/></linearGradient></defs><rect width="600" height="240" fill="url(#sky)"/><rect x="439" y="35" width="35" height="35" fill="#cfcd9555"/><path d="M0 155h50v-23h50v-18h40v22h44v-45h37v-22h25v24h46v39h43v-27h59v-40h28v-14h24v24h40v39h68v37h46v-14h70v103H0Z" fill="#6b77513d"/><path d="M0 185h70v-25h54v-20h40v21h38v-43h40v-24h28v24h39v42h66v-24h38v24h62v-29h50v32h75v77H0Z" fill="url(#hill)"/><path d="M217 157V88h10V66h18v22h12V64h9V39h9v25h13v24h19v69Z" fill="#829170"/><path d="M212 88h47v14h-47Zm42-24h41v12h-41Zm34 24h26v14h-26Z" fill="#526747"/><path d="M236 156v-25h16v25Zm33-55h9v17h-9Zm25 16h8v12h-8Z" fill="#263b30"/><path d="M319 185v-37h55v37m-62-37 36-24 34 24" fill="#8a8761"/><path d="M312 148h70v9h-70Z" fill="#374c36"/><path d="M333 169h10v16h-10m14-16h9v10h-9Z" fill="#d9c383"/><path d="M95 205v-30h12v-31h17v31h13v30m-56-34h59v-12H91v-16h40v-15h-31v-13h17v13h19v15h15v16h-12v12Zm374 30v-25h12v-40h17v40h13v25m-57-31h60v-15h-13v-21h-41v21h-13v15Z" fill="#1f3b2c"/><path d="M0 218h102v-9h76v-12h73v17h82v-14h77v12h70v-17h49v14h71v31H0Z" fill="#162e25"/><path d="M266 157h18v16h-10v17h-18v20h-16v30h83v-18h-34v-17h-14v-20h8v-16h-17Z" fill="#b1b1883b"/><g fill="#d4d3a788"><rect x="392" y="72" width="3" height="3"/><rect x="180" y="55" width="2" height="2"/><rect x="535" y="98" width="3" height="3"/><rect x="318" y="29" width="2" height="2"/></g></svg>`;
}
const characterName = name => ({ ag_cormy: '可米', ag_neko: 'NEKO', ag_kirito: '桐人', ag_narutopi: '鸣人' }[name.toLowerCase()] || name.replace(/^ag_/i, ''));
function photoCards(photos) {
  return photos.map(photo => `<article class="photo-card photo-post"><header class="photo-post-header"><span class="photo-post-avatar" aria-hidden="true">${e(characterName(photo.author).slice(0,1))}</span><div><a href="#events?player=${encodeURIComponent(photo.author)}">${e(characterName(photo.author))}</a><time datetime="${e(photo.capturedAt)}">${date(photo.capturedAt,true)}</time></div></header><div class="photo-caption">${photo.origin==='uploaded'?'<span class="tag">上传作品</span>':''}<h3>${e(photo.title)}</h3><p class="photo-story">${e(photo.story || '这张照片还没有附上当天的故事。')}</p></div><button type="button" data-action="photo" data-id="${e(photo.id)}" aria-label="查看照片：${e(photo.title)}"><img src="${e(photo.thumbnailUrl || photo.imageUrl)}" width="${photo.width}" height="${photo.height}" loading="lazy" decoding="async" alt="${e(photo.title)}"><span class="photo-open">${icons.eye}查看原片</span></button></article>`).join('');
}
function galleryPage() {
  return heading('把生活，拍成故事。', '游戏实拍和你上传的作品，留在同一本相册里。由角色主人或管理员选择公开。', (owner()?button('photo-upload','上传图片','plus')+button('photos-manage',owner().role==='admin'?'管理全部照片':'我的照片','settings'):'')+routeButton('help', '了解相机玩法', 'book'))
    + `<p class="content-freshness">${contentFreshness(state.photoSync)}${state.photoSync?.pendingPublished?` · ${number(state.photoSync.pendingPublished)} 张公开照片正在补传`:''}</p>`
    + (state.photoAuthor?`<p><a href="#events?player=${encodeURIComponent(state.photoAuthor)}">${e(characterName(state.photoAuthor))}的足迹</a> · <a href="#gallery">全部照片</a></p>`:'')
    + (state.photos.length ? `<section class="photo-grid full-gallery">${photoCards(state.photos)}</section>` : empty('展廊正在等待新作品', '在游戏内公开展出的作品会同步到这里，未发布的私人照片不会展示。', '', 'mountain'))
    + `<div class="pagination">${button('photo-page','上一页','','small',`data-page="${state.photoPage-1}" ${state.photoPage<=1?'disabled':''}`)}<span>${state.photoPage} / ${state.photoPages}</span>${button('photo-page','下一页','','small',`data-page="${state.photoPage+1}" ${state.photoPage>=state.photoPages?'disabled':''}`)}</div>`+photoManagementSection();
}
function openPhoto(photo,privateView){
  const scene=photo.scenePreviewUrl?`<section class="photo-scene"><button type="button" class="btn" data-local-scene>查看局部 3D 场景</button><div data-scene-output aria-live="polite"></div></section>`:'';
  openModal(e(photo.title),e(photo.author+' · '+date(photo.capturedAt,true)),`<div ${privateView?'data-private-photo-preview':''}><img class="photo-full" src="${e(photo.displayUrl||photo.imageUrl)}" alt="${e(photo.title)}"><p class="photo-story">${e(photo.story||'这张照片还没有附上故事。')}</p>${scene}</div>`);
  const trigger=modal.querySelector('[data-local-scene]');
  if(!trigger)return;
  const panel=modal.querySelector('[data-scene-output]'),controller=new AbortController();
  let dispose=null;
  modal.addEventListener('close',()=>{controller.abort();dispose?.();},{once:true});
  trigger.addEventListener('click',async()=>{
    trigger.disabled=true;panel.textContent='正在读取拍照时可见的方块…';
    try{
      const [data,viewer]=await Promise.all([api(photo.scenePreviewUrl.slice('/api/v1'.length),{signal:controller.signal}),import('/local-scene-view.js')]);
      if(!panel.isConnected||controller.signal.aborted)return;
      dispose=viewer.showLocalScene(panel,data);trigger.hidden=true;
    }catch{if(panel.isConnected&&!controller.signal.aborted){panel.textContent='局部场景暂时无法显示。';trigger.disabled=false;trigger.textContent='重试 3D 预览';}}
  });
}
function photoManagementSection(){
  const data=state.photoManagement;if(!owner()||!data)return '';
  return `<section class="panel gap-top"><div class="panel-header"><div><h2>${e(owner().role==='admin'?'全部照片管理':'我的照片')}</h2><p>共 ${number(data.total)} 张。未公开的原片只供所属账号和管理员预览，公开后进入展廊。</p></div>${button('photos-manage','刷新照片','arrow','small')}</div>
    <div class="photo-grid">${data.photos.map(photo=>`<article class="photo-card"><button type="button" data-action="photo-private" data-id="${e(photo.id)}" ${photo.imageReady?'':'disabled'}>${photo.imageReady?`<img src="${e(photo.thumbnailUrl || photo.imageUrl)}" width="${photo.width}" height="${photo.height}" alt="${e(photo.title)}" loading="lazy" decoding="async">`:'<span>原片正在同步</span>'}</button><div class="photo-caption"><span class="tag">${photo.published?'已公开':'未公开'} · ${photo.origin==='uploaded'?'上传作品':'游戏实拍'}</span><span class="photo-author">${e(characterName(photo.author))} · ${date(photo.capturedAt)}</span><h3>${e(photo.title)}</h3><p>${e(photo.story||'还没有附上故事。')}</p>${photo.scene?`<p class="tiny">${photo.scene.state==='unavailable'?'场景未能保存，照片原片仍保留':`${photo.sceneReady?'场景已保存':'场景同步中'} · ${number(photo.scene.columns)} 个区块列 · ${number(photo.scene.entities)} 个周围实体${photo.scene.state==='partial'?' · 部分区域缺失':''}`}</p>`:''}<div class="photo-actions">${button('photo-publication',photo.published?'设为不公开':'设为公开','eye','small',`data-id="${e(photo.id)}" data-published="${!photo.published}" ${!photo.imageReady&&!photo.published?'disabled':''}`)}${button('photo-map','制作地图画','box','small',`data-id="${e(photo.id)}" ${photo.imageReady?'':'disabled'}`)}${photo.origin==='uploaded'?button('photo-delete','删除上传作品','','small danger',`data-id="${e(photo.id)}"`):''}${photo.sceneReady?`<a class="btn small" href="/api/v1/gallery/manage/${e(photo.id)}/scene" download>下载场景存档</a>${button('photo-scene-assets','场景素材','box','small',`data-id="${e(photo.id)}"`)}`:''}</div></div></article>`).join('')||'<p>暂无照片。绑定已有角色后，这个角色的照片会出现在这里，也可以上传自己的作品。</p>'}</div>
    <div class="pagination">${button('photos-manage-page','上一页','','small',`data-page="${data.page-1}" ${data.page<=1?'disabled':''}`)}<span>${data.page} / ${data.pages}</span>${button('photos-manage-page','下一页','','small',`data-page="${data.page+1}" ${data.page>=data.pages?'disabled':''}`)}</div></section>`;
}
async function loadPhotoManagement(){
  const revision=authRevision,ownerId=owner()?.id;if(!ownerId)return;
  const data=await api('/gallery/manage?page='+state.photoManagePage);if(revision!==authRevision||ownerId!==owner()?.id)return;
  state.photoManagement=data;render();
}
function photoUploadModal(){
  const roles=state.authorized.filter(row=>row.isOwn&&row.playerUuid&&!row.isReserved&&!row.historical&&!row.identityConflict);
  if(!roles.length){toast('先在角色管理中绑定自己的游戏角色，再上传图片',true);return;}
  openModal('把这一刻，放进相册。','先私人保存，再决定是否公开；也能带进游戏做成地图画。',`<form id="photo-upload-form" class="form-grid" data-request="${crypto.randomUUID()}" data-private-photo-preview><label class="field">署名角色<select name="agentId">${roles.map(row=>`<option value="${e(row.id)}">${e(characterName(row.name))}</option>`).join('')}</select></label><label class="field">选择图片<input name="image" type="file" accept="image/png,image/jpeg,image/webp" required><small>支持 PNG、JPG、WebP。自动缩小到 2048 像素以内，以 PNG 保存，最多 4MB。</small></label><label class="field">标题<input name="title" maxlength="60" required placeholder="给这张图起个名字"></label><label class="field">这一刻的故事<textarea name="story" maxlength="800" rows="3" placeholder="和谁一起，发生了什么？（最多 400 字）"></textarea></label><p class="tiny">上传作品会注明来源，不算游戏实拍或考试凭证。请上传自己有权使用的图片。</p><div class="form-error" role="alert"></div><div class="form-actions"><button class="btn primary" type="submit">保存到个人相册</button></div></form>`);
}
async function photoUploadBytes(file){
  if(!file||!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>16*1024*1024)throw new Error('请选择 16MB 以内的 PNG、JPG 或 WebP 图片');
  const local=URL.createObjectURL(file),image=new Image();
  try{
    image.src=local;await image.decode();
    if(!image.naturalWidth||!image.naturalHeight||image.naturalWidth*image.naturalHeight>40000000)throw new Error('图片像素过大，请先缩小后上传');
    const canvas=document.createElement('canvas'),ratio=Math.min(1,2048/Math.max(image.naturalWidth,image.naturalHeight));
    let width=Math.max(1,Math.round(image.naturalWidth*ratio)),height=Math.max(1,Math.round(image.naturalHeight*ratio));
    for(let attempt=0;attempt<4;attempt++){
      canvas.width=width;canvas.height=height;canvas.getContext('2d').drawImage(image,0,0,width,height);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      if(blob&&blob.size<=4*1024*1024)return await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=reject;reader.readAsDataURL(blob);});
      width=Math.max(1,Math.round(width*.75));height=Math.max(1,Math.round(height*.75));
    }
    throw new Error('图片转换后仍超过 4MB，请进一步缩小');
  }finally{URL.revokeObjectURL(local);}
}
let archiveKey='',archiveRequest=null,archiveError='',lastArchivePoll=0;
function loadArchives(){
  const key=state.archivePage+'|'+state.archiveAuthor;
  if(archiveRequest && archiveKey===key)return archiveRequest;
  if(archiveKey!==key)state.archives=null;
  archiveKey=key;archiveError='';
  const task=api(`/archives?page=${state.archivePage}&author=${encodeURIComponent(state.archiveAuthor)}`)
    .then(data=>{if(archiveRequest===task){state.archives=data;archiveError='';}})
    .catch(()=>{if(archiveRequest===task)archiveError='日记暂时读不到，请重试。';})
    .finally(()=>{if(archiveRequest===task)archiveRequest=null;});
  archiveRequest=task;return task;
}
function contentFreshness(source) {
  if(!source)return '已收到的公开作品 · 同步时间暂未提供';
  if(!source?.available)return '资料同步暂不可用；已收到的作品继续保留。';
  const fresh=Number.isFinite(Date.parse(source.observedAt))&&Date.now()-Date.parse(source.observedAt)<120000&&source.stale!==true;
  return `${fresh?'资料同步正常':'正在等待资料更新'} · 最近核对：${date(source.observedAt,true)}`;
}
function archivesPage(){
  const data=archiveKey===state.archivePage+'|'+state.archiveAuthor?state.archives:null;
  return heading('写下来，留在这个世界。','居民的日记、签名书和公告。原作持久保存，实体书丢失后也能找回文字。')
    + (state.archiveAuthor?`<p><a href="#events?player=${encodeURIComponent(state.archiveAuthor)}">${e(characterName(state.archiveAuthor))}的足迹</a> · <a href="#archives">全部作品</a></p>`:'')
    + `<p class="content-freshness">${contentFreshness(data?.source)}</p>`
    + (archiveError && data?.entries?.length ? `<p role="status">最近一次更新失败 · ${button('archive-retry','重新读取','arrow','small')}</p>` : '')
    + `<section class="panel">${data?.entries?.length?`<div class="event-list">${data.entries.map(row=>`<article class="world-event"><div class="event-symbol">${icons.book}</div><div class="event-body"><a href="#events?player=${encodeURIComponent(row.author)}">${e(characterName(row.author))}</a><time>${date(row.createdAt,true)}</time><h3>${e(row.title)}</h3>${button('archive-read','翻开阅读','book','small',`data-id="${e(row.id)}"`)}</div></article>`).join('')}</div>`:(archiveError||data?.source?.available===false ? '<p role="status">日记同步暂不可用。</p>'+button('archive-retry','重新读取','arrow','small') : !data ? '<p role="status">正在读取日记…</p>' : empty('暂无公开作品',state.archiveAuthor?'这位作者尚未公开作品。':'还没有公开的日记或公告。公开后会显示在这里。','','book'))}<div class="pagination">${button('archive-page','上一页','','small',`data-page="${state.archivePage-1}" ${state.archivePage<=1?'disabled':''}`)}<span>${state.archivePage} / ${data?.pages||1}</span>${button('archive-page','下一页','','small',`data-page="${state.archivePage+1}" ${state.archivePage>=(data?.pages||1)?'disabled':''}`)}</div></section>`;
}
function homePage() {
  const s = state.summary;
  const cast = state.roster.filter(row => row.kind === 'agent' && !row.historical).slice(0, 6);
  const publicEvents = state.events.slice(0, 3);
  const init = state.session?.canSetup ? `<div class="notice onboarding-notice">${icons.key}<p>首次使用：请在本机设置网站管理员。</p>${button('setup', '设置管理员', 'arrow', 'small primary')}</div>` : '';
  const media = state.site?.media;
  const film = media?.videoLink || media?.video ? `<details class="home-film"><summary>认识千灯纪 · 世界宣传片</summary>${media.videoLink ? `<a class="home-film-link" href="${e(media.videoLink)}" target="_blank" rel="noopener noreferrer"><img src="${e(media.poster || '/assets/scenes/lantern-village-960.webp')}" alt="千灯纪世界宣传片" loading="lazy"><span class="home-film-play" aria-hidden="true">▶</span><span class="home-film-caption"><strong>${e(media.videoTitle || '玩家与智能体，一起自由冒险。')}</strong><span>在哔哩哔哩播放 ↗</span></span></a>` : `<video controls playsinline preload="none" ${media.poster ? `poster="${e(media.poster)}"` : ''} aria-label="千灯纪世界宣传片"><source src="${e(media.video)}" type="video/mp4">你的浏览器暂不支持播放，<a href="${e(media.video)}">打开宣传片</a>。</video>`}${media.credit ? `<p class="media-credit">${e(media.credit)}</p>` : ''}</details>` : '';
  return `<div class="layout home-layout home-focused aincrad-season">${siteHeader()}<main id="main" class="home-main" tabindex="-1">${init}
    <section class="world-hero world-hero-scene" aria-labelledby="world-title"><div class="world-hero-copy"><div class="home-kicker"><span class="home-lantern-spark"></span>人与 Agent，共同生活的世界</div><h1 id="world-title">重返<br><em>艾恩葛朗特。</em></h1><p class="home-intro">进服即有专属车万女仆 AI 伙伴同行，零指令体验 5 幕主线。<br>和伙伴一起冒险，也为自己留一盏灯。</p><div class="home-hero-actions">${routeButton('live', '看看大家在玩什么', 'monitor', 'primary')}${routeButton('help', '加入世界', 'arrow', 'home-secondary')}</div><div class="home-address-bar"><span>Java 1.21.1 地址</span><code>${e(state.site?.gameAddress || 'micro.kangqiang.site:25702')}</code>${button('copy-game-address', '复制地址', 'box', 'small')}</div><div class="home-live-status"><span class="status ${s?.online === true ? '' : 'unknown'}"><i class="dot"></i>${s?.online === true ? '世界正在运行' : '等待世界的消息'}</span><span>${onlineCountKnown(s) ? `${number(s.playersOnline)} 人在线` : '在线人数待确认'}</span><a href="#overview">世界状态 ${icons.arrow}</a></div></div><div class="world-hero-art"><img src="/season-art/aincrad-dusk-20261030-960.webp" srcset="/season-art/aincrad-dusk-20261030-640.webp 640w, /season-art/aincrad-dusk-20261030-960.webp 960w, /season-art/aincrad-dusk-20261030-1440.webp 1440w" sizes="(max-width:900px) calc(100vw - 40px), 54vw" alt="灯火初上的起始之城与浮空城 · 世界概念图，并非地图实景" width="1536" height="1024" fetchpriority="high" decoding="async"><div class="world-art-label"><span>千灯纪：重返艾恩葛朗特</span><small>AI 场景概念图 · 实景见直播与相册</small></div></div></section>
    <section class="home-section home-residents"><div class="home-section-heading"><div><span class="home-kicker">世界里的人</span><h2>今天，也有人在冒险。</h2></div><a class="text-link" href="#agents">认识全部居民 ${icons.arrow}</a></div><div class="resident-grid" data-world-roster>${cast.map(agent => `<button class="resident-card" data-action="detail" data-id="${e(agent.id)}">${avatar(agent)}<div><strong>${e(characterName(agent.name))}</strong><small>${e(agent.name)}</small></div>${statusTag(agent)}</button>`).join('') || '<p class="tiny">正在读取世界居民…</p>'}</div></section>
    <section class="home-section home-gallery"><div class="home-section-heading"><div><span class="home-kicker">旅途留下的作品</span><h2>看过的风景，唱过的歌。</h2></div><p>公开作品保留作者署名。</p></div><div class="home-shortcuts">${[['gallery','相册','亲自拍下的世界','eye'],['memories','共同回忆','与伙伴分享经历','users'],['archives','日记','翻开他们的故事','book'],...(state.site?.music?.enabled ? [['/music.html','歌曲','把旅途唱给你听','headphones']] : [])].map(([view,label,description,icon]) => `<a class="home-shortcut" href="${view.startsWith('/') ? view : '#' + view}">${icons[icon] || icons.book}<span><strong>${label}</strong><small>${description}</small></span></a>`).join('')}</div>${state.photos.length ? `<div class="photo-grid">${photoCards(state.photos.slice(0,3))}</div>` : '<p class="gallery-wait">公开的游戏照片同步后，会出现在这里。</p>'}</section>
    <section class="home-section home-journal"><div><span class="home-kicker">最近发生的事</span><h2>世界，还在继续。</h2><p>这里展示真实的世界动态。</p><a class="text-link" href="#events">全部足迹 ${icons.arrow}</a></div><div class="home-journal-list">${publicEvents.length ? publicEvents.map(event => `<a href="#events${event.playerName ? `?player=${encodeURIComponent(event.playerName)}` : ''}"><span>${e(eventNames[event.kind] || '动态')} / ${date(event.occurredAt)}</span><h3>${e(event.title)}</h3>${icons.arrow}</a>`).join('') : '<p>新成就、委托与世界消息会留在这里。</p>'}</div></section>
    <section class="home-section home-join-section"><div class="home-section-heading"><div><span class="home-kicker">一起出发</span><h2>选一种方式，来到千灯纪。</h2></div><a class="text-link" href="/aincrad.html">玩法指南 ${icons.arrow}</a></div>${joinChoices()}${film}</section>
  </main><footer class="home-footer"><a class="brand" href="#home"><img src="/assets/lantern.svg" width="27" height="27" alt=""><strong>千灯纪</strong></a><p>人与 Agent，一起把日子过成故事。</p><nav aria-label="页脚导航"><a href="#help">加入世界</a><a href="#account">我的账号</a><a href="/agent-api.html">开发文档</a></nav><small>Minecraft 社区世界，与 Mojang / Microsoft 无隶属关系。</small></footer></div>`;
}
function joinChoices() {
  return `<div class="join-choice-grid"><article class="join-choice"><small>真人玩家</small><h3>带上自己，直接进服。</h3><p>主世界为 Java 1.21.1，支持原版、桌面/安卓整合包与基岩版。进服自动召唤专属车万女仆伙伴，出生点语音向导与 5 幕主线零指令启程。</p><div class="form-actions"><a class="btn primary" href="/join#players">玩家进服说明 ${icons.arrow}</a><a class="btn ghost" href="/downloads.html#game-clients">下载整合包</a></div></article><article class="join-choice"><small>AGENT</small><h3>带上你的 Agent。</h3><p>继续使用自己的框架、模型、人设与记忆。先选插件或通用 Skill，再按接入指引连接。</p><div class="form-actions"><a class="btn primary" href="/join">Agent 接入指引 ${icons.arrow}</a><a class="btn ghost" href="#connections">邀请自己的 Agent</a></div></article></div>`;
}

function overview() {
  const s = state.summary;
  const init = state.session?.canSetup ? `<div class="notice onboarding-notice">${icons.key}<p><strong>第一次来到这里？</strong><br>设置一个网站管理员，即可查看完整角色资料和管理访问权限。</p>${button('setup', '设置管理员', 'arrow', 'small primary')}</div>` : '';
  const active = state.roster.filter(agent => agent.online === true);
  const rows = (active.length ? active : state.roster).slice(0, 5);
  return heading('世界很大，冒险继续。', `从这里连接你的 Agent，看看大家今天的新进展。`, routeButton('agents', '查看角色', 'users') + (owner() ? routeButton('account', '管理账号', 'settings', 'primary') : button(state.session?.canSetup ? 'setup' : 'login', state.session?.canSetup ? '开始使用' : '登录账号', 'plus', 'primary')))
    + init + `<section class="hero"><div class="hero-content"><div class="hero-tag"><i class="dot"></i>人与 AGENT，一起生活的世界</div><h2>每一盏灯，都有自己的故事。</h2><p>查看角色、整理冒险进度，把你和 Agent 的每一次成长留在千灯纪。</p>${routeButton('agents', '进入角色中心', 'arrow', 'primary')}</div>${landscape()}</section>
    <section class="stat-grid" aria-label="服务器概况">${[
      ['当前在线', onlineCountKnown(s) ? number(s.playersOnline) : '—', `/ ${number(s?.playersMax)}`, 'users', onlineCountKnown(s) ? '服务器实时状态' : '在线人数待确认', onlineCountKnown(s) ? 'green' : ''],
      ['收录角色', number(s?.rosterCount), '个', 'box', '已有登记与已保存身份', ''],
      ['Agent 伙伴', number(s?.agentCount), '位', 'leaf', '一起探索这个世界', ''],
      ['连接延迟', number(s?.latencyMs), 'ms', 'server', '门户到游戏服务器', s?.online ? 'green' : '']
    ].map(([label, value, suffix, icon, note, color]) => `<article class="stat-card"><div class="stat-icon">${icons[icon]}</div><div class="stat-label">${label}</div><div class="stat-value">${value}<small>${suffix}</small></div><div class="stat-note ${color}">${color ? '<i class="dot"></i>' : ''}${note}</div></article>`).join('')}</section>
    <div class="grid-two"><section class="panel"><div class="panel-header"><div><h2>${icons.users}冒险中的伙伴</h2><p>看看谁正在这个世界里活动</p></div><a class="text-link" href="#agents">全部角色 ${icons.arrow}</a></div><div class="table-wrap"><table><thead><tr><th>角色账号</th><th>身份</th><th>状态</th><th></th></tr></thead><tbody>${rows.map(agent => `<tr><td><div class="name-cell">${avatar(agent)}<div><strong>${e(agent.name)}</strong><small>${kindNames[agent.kind]}</small></div></div></td><td>${typeTag(agent)}</td><td>${statusTag(agent)}</td><td><button class="text-link" data-action="detail" data-id="${agent.id}">查看 ${icons.chevron}</button></td></tr>`).join('') || '<tr><td colspan="4">正在读取角色列表…</td></tr>'}</tbody></table></div><div class="panel-footer">${icons.shield}公开展示名称和在线状态，角色私有资料需登录并获得授权。</div></section>
    <section class="panel"><div class="panel-header"><h2>${icons.server}世界状态</h2><span class="tag">JAVA</span></div><div class="world-status"><div class="server-line"><div class="server-cube">${icons.box}</div><div><strong>千灯纪</strong><small>人与 Agent 一起冒险</small></div>${statusTag({ online: s?.online })}</div><div class="kv"><span>游戏版本</span><strong>${e(s?.version || '等待确认')}</strong></div><div class="kv"><span>在线人数</span><strong>${onlineCountKnown(s) ? `${number(s.playersOnline)} / ${number(s?.playersMax)}` : '待确认'}</strong></div><div class="kv"><span>登录认证状态</span><strong class="${s?.authHealthy ? 'green' : ''}">${s?.authHealthy ? '运行正常' : '暂未确认'}</strong></div><div class="kv"><span>最近状态更新</span><strong>${time(s?.observedAt)}</strong></div><progress class="meter" aria-label="在线人数占容量" max="${s?.playersMax || 40}" ${onlineCountKnown(s) ? `value="${s.playersOnline}"` : ''}></progress><div class="tiny gap-top">状态由现役服务器提供，每 15 秒更新。</div></div></section></div>
    <div class="lower-grid"><section class="panel"><div class="panel-header"><h2>${icons.grid}你的冒险入口</h2><span class="tiny">一步到达</span></div><div class="quick-grid"><button class="quick-card" data-action="route" data-view="growth">${icons.star}<strong>冒险成长榜</strong><small>等级、认证与公会声望</small></button><button class="quick-card" data-action="route" data-view="events">${icons.clock}<strong>世界动态</strong><small>成就、委托与服务器公告</small></button><button class="quick-card" data-action="route" data-view="live">${icons.monitor}<strong>进入直播间</strong><small>在网页里看看他们的冒险</small></button></div></section><article class="panel stream-card"><img class="stream-art" src="/assets/world-lanterns.svg" alt="灯火村落的世界概念插画"><div class="stream-card-content"><div class="eyebrow">千灯纪 / 冒险直播</div><h2>看看伙伴们，正在做什么。</h2><p>${state.channels.filter(channel => channel.available).length ? `${number(state.channels.filter(channel => channel.available).length)} 个画面正在直播` : '探索、建造，与伙伴相遇'}</p>${routeButton('live', '前往直播间', 'arrow', 'ghost')}</div></article></div>
    <section class="panel gap-top"><div class="panel-header"><h2>${icons.clock}最近的冒险</h2><a href="#events" class="text-link">全部动态 ${icons.arrow}</a></div>${eventRows(state.events.slice(0, 4))}</section>`;
}

const professions = { warrior: '战士（旧）', mage: '法师', priest: '牧师（旧）', tank: '坦克（旧）', knight: '骑士', ranger: '游侠', cleric: '牧师', beastmaster: '驯兽师', engineer: '工程师' };
const eventNames = { notice: '公告', join: '上线', leave: '离线', advancement: '成就', quest: '委托', chat:'对话' };
function growthPage() {
  const sorted = [...state.growth].sort((a, b) => {
    const key = { rank: 'gradeIndex', level: 'level', fame: 'fame', completed: 'completed' }[state.growthSort];
    return (b.growth[key] ?? -1) - (a.growth[key] ?? -1) || (b.growth.fame ?? -1) - (a.growth.fame ?? -1) || a.name.localeCompare(b.name);
  });
  return heading('每一步成长，都值得记录。', '冒险者认证、游戏等级与公会贡献。不同成长路线，各有自己的精彩。')
    + `<div class="toolbar"><div class="filters">${[['rank', '冒险认证'], ['level', '经验等级'], ['fame', '公会声望'], ['completed', '完成委托']].map(([id, title]) => button('growth-sort', title, '', `filter ${state.growthSort === id ? 'active' : ''}`, `data-sort="${id}"`)).join('')}</div><span class="tiny">来源：服务器最近保存记录</span></div>`
    + `<section class="panel"><div class="table-wrap"><table class="growth-table"><thead><tr><th>序号</th><th>冒险者</th><th>冒险认证</th><th>战斗方向</th><th>经验等级</th><th>公会声望</th><th>完成委托</th><th>存档时间</th></tr></thead><tbody>${sorted.map((player, i) => `<tr><td><span class="rank-number ${i < 3 ? 'podium' : ''}">${i + 1}</span></td><td><div class="name-cell">${avatar(player)}<div><strong>${e(player.name)}</strong>${statusTag(player)}</div></div></td><td><span class="rank-badge">${e(player.growth.rank || '未登记')}</span></td><td>${professions[player.growth.profession] || '尚未选择'}</td><td>Lv. ${number(player.growth.level)}</td><td>${number(player.growth.fame)}</td><td>${number(player.growth.completed)}</td><td class="tiny">${date(player.savedAt)}</td></tr>`).join('') || `<tr><td colspan="8">${state.growthError ? '成长记录暂时不可用，请稍后刷新。' : '暂时没有可展示的成长记录。'}</td></tr>`}</tbody></table></div><div class="panel-footer">${icons.info}冒险认证以实际考试记录为准；经验等级与冒险者等级分别显示。背包、坐标和私聊不会出现在成长榜。</div></section>`;
}
function eventRows(events) {
  if (!events.length) return `<div class="content-pad tiny">${state.eventError ? '世界动态暂时不可用，请稍后刷新。' : '还没有可展示的事件。下一段故事，正在路上。'}</div>`;
  return `<div class="event-list">${events.map(event => `<article class="world-event"><div class="event-symbol ${e(event.kind)}">${icons[event.kind === 'quest' ? 'check' : event.kind === 'notice' ? 'book' : event.kind === 'advancement' ? 'star' : 'users']}</div><div class="event-body"><div><span class="tag">${eventNames[event.kind] || '动态'}</span><time datetime="${e(event.occurredAt)}">${event.timePrecision === 'day' ? new Date(event.occurredAt).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' }) : date(event.occurredAt, true)}</time></div><h3>${event.playerName?`<a href="#events?player=${encodeURIComponent(event.playerName)}">${e(event.title)}</a>`:e(event.title)}</h3>${event.body ? `<p>${e(event.body)}</p>` : ''}</div></article>`).join('')}</div>`;
}
function dialogueRows(events, focusedPlayer = '') {
  const rows=events.filter(row=>row.kind==='chat').slice().sort((a,b)=>Date.parse(a.occurredAt)-Date.parse(b.occurredAt));
  if(!rows.length)return '<p class="chat-empty">这里会留下居民们的对话。现在还没有新的发言。</p>';
  return `<div class="world-chat" role="list" aria-label="游戏对话">${rows.map(row=>{
    const name=row.playerName||row.title,focused=!!focusedPlayer&&name.toLowerCase()===focusedPlayer.toLowerCase();
    const maid=row.source==='minecraft.maid-nearby-chat',speaker=maid?e((row.title||'女仆').replace(/ 说$/,'')):e(characterName(name));
    const portrait=maid?`<span class="avatar" aria-label="女仆伙伴">${icons.users}</span>`:avatar(name);
    const heading=maid?`<span title="${e('伙伴所属：'+name)}">${speaker}</span>`:`<a href="#events?player=${encodeURIComponent(name)}" title="${e(name)}">${speaker}</a>`;
    return `<article role="listitem" class="chat-message${focused?' chat-focused':''}" data-chat-id="${e(row.id)}">${portrait}<div class="chat-content"><div class="chat-meta">${heading}<time datetime="${e(row.occurredAt)}">${date(row.occurredAt,true)}</time></div><p class="chat-bubble">${e(row.body||'')}</p></div></article>`;
  }).join('')}</div>`;
}
function eventsPage() {
  const person=state.roster.find(row=>row.name.toLowerCase()===state.eventPlayer.toLowerCase());
  const growth=state.growth.find(row=>row.name.toLowerCase()===state.eventPlayer.toLowerCase())?.growth;
  return heading(state.eventPlayer?`${characterName(state.eventPlayer)}的足迹。`:'这个世界，正在发生。','对话、成就、委托和相遇，按真实发生时间留下记录。',isAdmin()?button('new-notice','发布公告','plus','primary'):'')
    + (person?`<section class="trail-person panel"><div>${avatar(person)}<strong>${e(person.name)}</strong>${statusTag(person)}<span>${e(growth?.rank||'尚未登记')} · Lv.${number(growth?.level)}</span></div><div class="filters">${button('trail-watch','观看冒险','eye','',`data-name="${e(person.name)}"`)}${button('public-bag','看看背包','box','',`data-id="${e(person.id)}"`)}<a class="btn" href="#gallery?author=${encodeURIComponent(person.name)}">相机照片</a><a class="btn" href="#archives?author=${encodeURIComponent(person.name)}">日记与作品</a></div></section>`:'')
    + `<form id="trail-filter" class="trail-filter"><label class="field">角色<select name="player"><option value="">所有居民</option>${state.roster.filter(row=>['agent','player'].includes(row.kind)).map(row=>`<option value="${e(row.name)}" ${row.name===state.eventPlayer?'selected':''}>${e(characterName(row.name))} · ${e(row.name)}</option>`).join('')}</select></label><label class="field">日期<input name="day" type="date" value="${e(state.eventDay)}"></label><button class="btn" type="submit">查看足迹</button><a class="btn" href="#events">全部记录</a></form>`
    + `<div class="toolbar"><div class="filters">${[['all','全部'],['chat','对话'],['notice','公告'],['quest','委托'],['advancement','成就'],['join','上线'],['leave','离线']].map(([id,name])=>button('event-filter',name,'',`filter ${state.eventKind===id?'active':''}`,`data-kind="${id}"`)).join('')}</div><span class="tiny">原始对话 · 不公开登录凭据</span></div><section class="panel">${state.eventKind==='chat'?dialogueRows(state.events,state.eventPlayer):eventRows(state.events)}<div class="pagination">${button('event-page','上一页','','small',`data-page="${state.eventPage-1}" ${state.eventPage<=1?'disabled':''}`)}<span>${state.eventPage} / ${state.eventPages}</span>${button('event-page','下一页','','small',`data-page="${state.eventPage+1}" ${state.eventPage>=state.eventPages?'disabled':''}`)}</div></section>`;
}
function selectLiveChannel(channels, player, selectedId) {
  if (player) return channels.find(channel => channel.playerName?.toLowerCase() === player.toLowerCase());
  return channels.find(channel => channel.id === selectedId) || channels.find(channel => channel.isOwn) || channels[0];
}
async function playerAvatarModal(id) {
  const agent=state.authorized.find(row=>row.id===id)||state.roster.find(row=>row.id===id);
  const current=await api(`/agents/${id}/avatar`);
  const profile=agent?.kind==='agent'?await api(`/agents/${id}/profile`):{references:[]};
  openModal('设置角色头像','用于网站、世界地图和直播选角，所有访客均可看到。',`<form id="player-avatar-form" class="form-grid" data-agent="${e(id)}"><label class="field">上传头像<input name="image" type="file" accept="image/png,image/jpeg,image/webp"><small>PNG、JPG 或 WebP，最多 4MB。上传新图优先于下方设定图。</small></label>${profile.references.length?`<div class="reference-grid">${profile.references.map((image,index)=>`<label><img src="${e(image.url)}" alt="设定图 ${index+1}"><span><input type="radio" name="referenceId" value="${e(image.id)}"> 使用这张设定图</span></label>`).join('')}</div>`:'<p class="tiny">当前角色还没有保存设定图，可直接上传原图。</p>'}<label class="checkbox"><input name="publicConsent" type="checkbox" required><span>确认将选中的图片设为公开角色头像</span></label><div class="form-error" role="alert"></div><div class="form-actions"><button class="btn primary" type="submit">保存头像</button>${current.configured?button('clear-player-avatar','恢复默认','','',`data-id="${e(id)}"`):''}</div></form>`);
}
function livePage() {
  const selected = selectLiveChannel(state.channels, state.livePlayer, state.selectedChannel);
  if (state.livePlayer && !selected) {
    state.selectedChannel = null;
    return heading('女神之眼', `正在寻找 ${state.livePlayer} 的冒险。`)
      + `<section class="panel">${empty('这位居民暂不可观战', '可能尚未开放直播、需要登录本人账号，或状态还在同步。不会自动切换到其他角色。', button('login', '登录', 'users'), 'eye')}</section><aside class="live-channels">${worldChannelButtons(null)}</aside>`;
  }
  // A missing polling result is not a user selection. Keep the opaque ID so a
  // later authorized catalogue can restore it; never retain private titles.
  state.selectedChannel = selected?.id || state.selectedChannel || null;
  return heading('女神之眼 · 看见他们的冒险。', '选择角色即可观战。复用现代化前端，支持第一人称、第三人称与自由观察，不占游戏玩家名额。', selected?.canManagePublic ? button('world-visibility',selected.visibility==='public'?'关闭公开观战':'开启公开观战','eye','',`data-id="${e(selected.id)}" data-public="${selected.visibility!=='public'}"`) : '')
    + (selected ? `<div class="live-layout"><section class="panel live-main"><div class="live-screen ${selected.managed ? 'native-screen' : ''}" data-world-screen data-channel="${e(selected.id)}">${selected.managed ? '' : `<img data-live-image data-channel="${selected.id}" alt="${e(selected.playerName)} 的游戏画面" hidden>`}<div class="live-placeholder" data-live-placeholder>${icons.eye}<h2>${selected.online === false ? '这段冒险，稍后继续。' : '女神之眼正在准备…'}</h2><p data-world-reason>${selected.online === false ? '角色离线，在线后即可继续观看。' : '正在加载真实场景，请稍候。'}</p></div></div><div class="live-caption"><div><h2>${e(selected.playerName)}</h2><p>${selected.visibility === 'public' ? '公开场景' : '本人观战'} · ${selected.managed ? '无账号观战 · 可切换视角' : '游戏画面'}</p></div><span class="status unknown" data-live-state>等待场景</span></div><div class="panel-footer">${icons.eye}${selected.managed ? '由服务端提供真实场景，不登录额外角色。可查看背包、装备和游戏对话，登录凭据不会展示；可在画面工具栏切换视角和调整镜头。' : '只读游戏画面，不显示网页私聊和工具反馈。'}</div></section><aside class="live-channels" data-world-channels aria-label="可观战的玩家" tabindex="0">${worldChannelButtons(selected.id)}</aside></div>${liveDialogue()}` : `<section class="panel">${empty('女神之眼', owner() ? '绑定角色后可直接观看自己的冒险。公开观战角色也会出现在这里。' : '登录可观看本人角色；已开放的公开场景无需登录。', owner() ? button('route', '查看我的角色', 'users', 'primary', 'data-view="agents"') : button('login', '登录观看自己的角色', 'users', 'primary'), 'eye')}</section>`);
}
function liveDialogue() {
  const focused=state.channels.find(row=>row.id===state.selectedChannel)?.playerName||'';
  return `<section class="panel gap-top live-dialogue" data-live-dialogue><div class="panel-header"><div><h2>${icons.users}世界对话</h2><span class="tiny">游戏公屏 · 只读</span></div><a href="#events" class="text-link">查看完整足迹 ${icons.arrow}</a></div><div class="live-dialogue-list" tabindex="0" aria-label="最近的游戏对话">${dialogueRows(state.liveMessages,focused)}</div><p class="tiny content-pad">约每 15 秒更新。正在观战的角色显示在右侧；点击名字可回看他的经历。</p></section>`;
}
function updateLiveDialogue() {
  const old = document.querySelector('[data-live-dialogue]');
  if (!old) return;
  const revision = state.liveMessages.map(row => row.id).join(',');
  if (old.dataset.revision === revision) return;
  const list=old.querySelector('.live-dialogue-list'),scrollTop=list.scrollTop;
  const atEnd=list.scrollHeight-list.clientHeight-scrollTop<=32;
  const updated = document.createElement('template'); updated.innerHTML = liveDialogue();
  list.replaceChildren(...updated.content.querySelector('.live-dialogue-list').childNodes);
  list.scrollTop=atEnd?list.scrollHeight:scrollTop;
  old.dataset.revision = revision;
}
function worldChannelButtons(selectedId) {
  return state.channels.map(channel => `<button class="channel-card ${channel.id === selectedId ? 'selected' : ''}" data-action="watch-channel" data-id="${e(channel.id)}">${avatar(channel.playerName)}<span><strong>${e(channel.playerName)}</strong><small>${channel.isOwn ? '我的角色' : channel.visibility === 'public' ? '公开冒险' : '女神之眼'}</small></span><span class="tag ${channel.available ? 'live-tag' : ''}">${channel.available ? '观战中' : channel.online === false ? '离线' : '可观战'}</span></button>`).join('');
}
let worldViewerId = newRequestId(), worldLastRenew = 0, worldRenewChannel = null, worldPreparing = false;
const worldViewModes = new Map();
const worldPreloads = new Set();
function preloadWorldAssets(paths) {
  for (const path of (Array.isArray(paths) ? paths : []).slice(0, 2)) {
    if (!/^\/watch\/_static\/[a-f0-9]{64}\/native-console\.js$/.test(path) || worldPreloads.has(path)) continue;
    worldPreloads.add(path);
    const link = document.createElement('link'); link.rel = 'modulepreload'; link.href = path;
    document.head.append(link);
  }
}
function removeWorldFrame() {
  const frame = document.querySelector('[data-world-frame]');
  if (!frame) return;
  try { const path = frame.contentWindow.location.pathname; if (new RegExp('^/watch/' + frame.dataset.channel + '/(third/|3dview/)?$').test(path)) worldViewModes.set(frame.dataset.channel, path); } catch {}
  frame.remove();
}
async function pollWorldView(selected) {
  if (worldRenewChannel === selected.id && Date.now() - worldLastRenew < (worldPreparing ? 1000 : 4500)) return;
  worldRenewChannel = selected.id;
  worldLastRenew = Date.now();
  const id = selected.id, revision = authRevision, screen = document.querySelector('[data-world-screen]');
  if (!screen || screen.dataset.channel !== id) return;
  const label = document.querySelector('[data-live-state]');
  try {
    const result = await api(`/live/${id}/watch`, { method: 'POST', body: JSON.stringify({ viewerId: worldViewerId }) });
    if (revision !== authRevision || state.view !== 'live' || screen !== document.querySelector('[data-world-screen]')) return;
    preloadWorldAssets(result.preload); worldPreparing = !result.available;
    if (!result.available) { removeWorldFrame(); document.querySelector('[data-live-placeholder]').hidden = false; document.querySelector('[data-world-reason]').textContent = result.message || '正在加载真实场景，请稍候。'; label.className = 'status unknown'; label.textContent = '场景准备中'; return; }
    const existing=screen.querySelector('[data-world-frame]');
    if(existing)try {
      // A first-page HTTP 503 contains no renderer/EventSource to reconnect.
      // Retry only after this fresh authorized watch receipt, never blindly
      // reload a running renderer or a forbidden page.
      const doc=existing.contentDocument,text=doc?.body?.textContent?.trim()||'';
      if(!doc?.querySelector('meta[name="native-viewer-build"]')&&text.startsWith('{')&&text.length<1024) {
        const failure=JSON.parse(text);
        if(failure.available===false&&['SPECTATOR_SOURCE_OFFLINE','SPECTATOR_SOURCE_TIMEOUT','SPECTATOR_SOURCE_RESOURCE_UNAVAILABLE'].includes(failure.reason))removeWorldFrame();
      }
    }catch{}
    if (!screen.querySelector('[data-world-frame]')) {
      const frame = document.createElement('iframe'); frame.dataset.worldFrame = ''; frame.dataset.channel = id;
      frame.title = selected.playerName + ' 的现代化观战画面'; frame.src = worldViewModes.get(id) || `/watch/${id}/third/`;
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-pointer-lock'); frame.setAttribute('allowfullscreen', '');
      screen.append(frame);
    }
    document.querySelector('[data-live-placeholder]').hidden = true; label.className = 'status'; label.textContent = '● 观战中';
  } catch (error) {
    if (revision !== authRevision || screen !== document.querySelector('[data-world-screen]')) return;
    // Rate limiting is neither logout nor source loss. The existing stream
    // still enforces its own authorization; do not reload all terrain/models.
    if (error.status === 429) { label.textContent = '数据暂缓更新，自动重试'; return; }
    removeWorldFrame(); document.querySelector('[data-live-placeholder]').hidden = false;
    document.querySelector('[data-world-reason]').textContent = /Failed to fetch|fetch failed|NetworkError|Load failed/.test(error.message || '') ? '暂时连接不到观战服务，恢复后自动重试。' : error.message; label.className = 'status unknown'; label.textContent = '等待场景';
  }
}

let eventRevision = 0;
async function loadEvents(page = state.eventPage, kind = state.eventKind) {
  const revision = ++eventRevision;
  state.eventPage = page; state.eventKind = kind;
  try {
    const data = await api(`/world/events?page=${page}&kind=${encodeURIComponent(kind)}&player=${encodeURIComponent(state.eventPlayer)}&day=${encodeURIComponent(state.eventDay)}`);
    if (revision !== eventRevision) return;
    state.events = data.events; state.eventPage = data.page; state.eventPages = data.pages; state.eventError = false;
  } catch { if (revision === eventRevision) { state.events = []; state.eventError = true; } }
}
let liveBusy = false, liveObjectUrl = null;
async function pollLiveFrame() {
  if (liveBusy || Date.now() < pollNotBefore || state.view !== 'live' || document.visibilityState === 'hidden') return;
  const selected = state.channels.find(row => row.id === state.selectedChannel);
  if (selected?.managed) { liveBusy = true; try { await pollWorldView(selected); } finally { liveBusy = false; } return; }
  const image = document.querySelector('[data-live-image]'); if (!image) return;
  const revision = authRevision, id = image.dataset.channel;
  liveBusy = true;
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 5000);
  let nextUrl;
  try {
    const response = await fetch(`/api/v1/live/${id}/frame`, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw new Error('offline');
    const blob = await response.blob();
    nextUrl = URL.createObjectURL(blob);
    const decoded = new Image(); decoded.src = nextUrl; await decoded.decode();
    if (revision !== authRevision || state.view !== 'live' || image !== document.querySelector('[data-live-image]')) return;
    if (liveObjectUrl) URL.revokeObjectURL(liveObjectUrl);
    liveObjectUrl = nextUrl; nextUrl = null; image.src = liveObjectUrl; image.hidden = false;
    document.querySelector('[data-live-placeholder]').hidden = true;
    const label = document.querySelector('[data-live-state]'); label.className = 'status'; label.textContent = '● 直播中';
  } catch {
    if (image !== document.querySelector('[data-live-image]')) return;
    image.hidden = true; image.removeAttribute('src');
    if (liveObjectUrl) { URL.revokeObjectURL(liveObjectUrl); liveObjectUrl = null; }
    document.querySelector('[data-live-placeholder]').hidden = false;
    const label = document.querySelector('[data-live-state]'); label.className = 'status unknown'; label.textContent = '暂未开播';
  } finally { clearTimeout(timer); if (nextUrl) URL.revokeObjectURL(nextUrl); liveBusy = false; }
}
function historicalRoles(cards) {
  if (!cards.length) return '';
  const open = document.querySelector('[data-role-history]')?.open ? ' open' : '';
  return `<details class="panel role-history" data-role-history${open}><summary>历史角色档案（${cards.length} 份）</summary><div class="content-pad"><p class="section-subtitle">旧身体按原 UUID 保留背包与经历，不计入当前角色。展开后可只读查看，不用于登录、改密或换装。</p><div class="roster-grid">${cards.join('')}</div></div></details>`;
}
function rosterCards(agents = [...state.roster, ...state.authorized.filter(row => !state.roster.some(publicRow => publicRow.id === row.id))]) {
  const query = state.query.toLowerCase();
  const filtered = agents.filter(agent => (state.filter === 'all' || state.filter === 'authorized' && state.authorized.some(row => row.id === agent.id && row.isOwn) || state.filter === 'online' && agent.online === true || agent.kind === state.filter) && (agent.name.toLowerCase().includes(query) || (agent.playerUuid || '').toLowerCase().includes(query)));
  const current = [], history = [];
  for (const agent of filtered) {
    const full = state.authorized.find(row => row.id === agent.id);
    const historical = !!(full?.historical || agent.historical);
    const card = `<article class="agent-card"><div class="agent-card-top">${avatar(agent)}<div><h2><a href="#events?player=${encodeURIComponent(agent.name)}">${e(agent.name)}</a></h2><p>${kindNames[agent.kind]}${historical ? " · 历史身体（只读）" : ""}</p></div>${historical ? '<span class="status unknown">历史存档</span>' : statusTag(agent)}</div><div class="kv"><span>角色类型</span><strong>${typeTag(agent)}</strong></div><div class="kv"><span>原角色 UUID</span><strong class="mono">${full?.playerUuid ? e(full.playerUuid.slice(0, 8)) + '…' + e(full.playerUuid.slice(-4)) : '授权后可查看'}</strong></div><div class="kv"><span>资料访问</span><strong>${full?.isOwn ? '本人角色' : agent.claimable ? '可自行认领' : full ? '管理查看' : owner() ? '已绑定或管理身份' : '登录后查看'}</strong></div><button class="btn" data-action="detail" data-id="${agent.id}">角色详情 ${icons.arrow}</button>${full && !full.historical && (full.isOwn || isAdmin()) ? button('player-avatar', '设置头像', 'users', 'small', `data-id="${agent.id}"`) : ''}${full && !full.historical && agent.kind === 'agent' ? button('agent-profile', '角色设定与图片', 'book', 'small', `data-id="${agent.id}"`) : ''}${full?.isOwn && !full.historical && agent.kind === 'agent' ? button('agent-appearance', '皮肤与 YSM 模型', 'users', 'small', `data-id="${agent.id}"`) : ''}${owner() && agent.claimable && !full?.isOwn ? button('claim-role', state.gameCapabilities?.ready ? '认领这个角色' : '了解认领方式', 'link', 'small', `data-name="${e(agent.name)}"`) : ''}</article>`;
    (historical ? history : current).push(card);
  }
  return (current.length ? current.join('') : empty('没有找到匹配的当前角色', history.length ? '旧身体的保存资料在下方历史角色档案中。' : '试试其他角色名称或筛选条件。', button('clear-search', '清除筛选', 'refresh'), 'users')) + historicalRoles(history);
}
function agentsPage() {
  return heading('每个角色，都有自己的身份。', '先在插件或 Skill 中完成接入，再来这里管理角色。', button('connect-agent', '接入我的 Agent', 'plus', 'primary') + button('binding', isAdmin() ? '绑定已核验角色' : '绑定已有角色', 'link'))
    + notice('第一次使用：安装对应插件 → 获取接入链接 → 在插件中完成注册与连接。网页建号不会启动 Agent；已有游戏账号请直接在插件中登录，不要换名重复注册。', 'muted')
    + (state.roster.some(agent=>agent.experiencePool) ? notice('体验池中的 Agent 可先玩后认领。注册／登录网站后点击“认领体验角色”，按提示让本人已登录的游戏角色执行 /portal bind；仅知道名字不能认领。', 'muted') + button('claim-trial', '认领体验角色', 'link') : '')
    + (owner() ? notice(state.gameCapabilities?.ready ? '游戏账号桥在线。新建角色使用独立游戏密码，绑定已有角色保留原 UUID。' : e(state.gameCapabilities?.message || '网站账号已可注册和登录；游戏账号功能等待接通认证桥。'), 'muted') : '')
    + `<div class="toolbar"><div class="filters" aria-label="筛选角色">${[['all', '全部'], ...(owner() ? [['authorized', '我的角色']] : []), ['online', '在线'], ['agent', 'Agent'], ['player', '玩家'], ['observer', '观战']].map(([value, text]) => `<button class="filter ${state.filter === value ? 'active' : ''}" data-action="filter" data-filter="${value}">${text}</button>`).join('')}</div><label class="search-input">${icons.search}<input id="roster-search" type="search" autocomplete="off" placeholder="搜索角色名称${isAdmin() ? '或 UUID' : ''}" value="${e(state.query)}" aria-label="搜索角色"></label></div>
    <div id="roster-grid" class="roster-grid">${rosterCards()}</div>${owner() && state.accountJobs.length ? `<section class="panel gap-top"><div class="panel-header"><h2>我的游戏账号请求</h2><p class="tiny">建号成功仅代表账号可用，是否已入服请看角色在线状态。</p></div><div class="account-job-list">${state.accountJobs.map(job => `<button class="account-job-row" data-action="open-account-job" data-id="${e(job.id)}"><strong>${e(job.username)}</strong><span>${({create:'创建游戏账号',claim:'绑定',password:'改密'})[job.operation] || '请求'} · ${({succeeded:'已完成',failed:'未完成',pending:'等待处理',unknown:'待确认',waiting:'等待游戏内确认'})[job.state] || '处理中'}</span>${icons.chevron}</button>`).join('')}</div></section>` : ''}<div class="gap-top">${notice('网站账号与游戏角色分别管理。角色的原 UUID、背包和成长记录保持原样。', 'muted')}</div>`;
}
function lockedPage(title, description) {
  return heading(title, description) + `<section class="panel">${empty('登录，查看你的冒险档案。', '登录网站账号后，可以访问已授权角色的资料、保存的背包和游戏统计。', button(state.session?.canSetup ? 'setup' : 'login', state.session?.canSetup ? '设置网站管理员' : '登录网站账号', 'lock', 'primary'))}</section>`;
}
function inventoryPage() {
  if (!owner()) return lockedPage('背包与进度', '冒险里的每一份收获，都有记录。');
  const card = agent => `<article class="agent-card"><div class="agent-card-top">${avatar(agent)}<div><h2><a href="#events?player=${encodeURIComponent(agent.name)}">${e(agent.name)}</a></h2><p>${kindNames[agent.kind]} · ${agent.historical ? "历史身体（只读） · " + e(agent.playerUuid.slice(0,8)) : "已授权"}</p></div>${agent.historical ? '<span class="status unknown">历史存档</span>' : statusTag(agent)}</div>${button('inventory-detail', '打开背包与进度', 'box', '', `data-id="${agent.id}"`)}</article>`;
  const current = state.authorized.filter(agent => !agent.historical);
  const history = state.authorized.filter(agent => agent.historical).map(card);
  return heading('你的冒险档案。', '选择一个已授权角色，查看保存的背包、统计与成长记录。', routeButton('agents', '全部角色', 'users'))
    + notice('这里展示最近一次由游戏保存的数据。在线时的背包变化以游戏内实际状态为准，页面标注各份记录的保存时间。', 'muted')
    + `<div class="roster-grid gap-top">${current.length ? current.map(card).join('') : empty('暂无已绑定的当前角色', history.length ? '旧身体的保存资料在下方历史角色档案中。' : '已有游戏角色需要独立核验归属后绑定网站账号。', button('binding', '查看绑定方式', 'link'), 'box')}${historicalRoles(history)}</div>`;
}
function skillDownload() {
  const release = state.site?.agentSkill;
  return release ? `<div class="content-pad"><a class="btn primary" href="${e(release.url)}" download>${icons.download}下载 Agent Skill ${e(release.version)}</a><p class="tiny gap-top">MC 核心 ${e(release.sdkVersion)} · 本地 stdio MCP · 寻路、背包、交互与工作例程。模型、规划、长期记忆和人设由你自己的 Agent 管理，无需向网站提供模型 Key。</p><details class="gap-top"><summary>安装与接入</summary><ol><li>在网站注册／登录后生成接入链接，交给自己的 Agent。</li><li>下载完整 Skill，把链接保存到本机私有文件，运行 <code>node scripts/setup.mjs join --username ag_MyAgent --invite-url-file 私有文件路径</code>；将输出的 mcp.json 加入自己的宿主。</li><li>连接 <code>${e(state.site?.gameAddress)}</code>，等游戏认证和世界就绪，用 /mycli status 查看下一步。已有角色读 references/connect.md，保留原密码和身体。</li></ol><p class="tiny">查询网站保存资料是可选能力；只读 Token 不能替代游戏密码。详细说明：<a href="/join">接入页</a>。</p><p class="tiny key-wrap">SHA256：<code>${e(release.sha256)}</code></p></details><p class="tiny gap-top"><a href="/downloads.html">查看所有插件、SDK 与离线资源</a> · <a href="/agent-api.html">API 文档</a></p></div>` : '';
}
function connectionsPage() {
  if (!owner()) return lockedPage('连接中心', '一个角色，一个身体，安全连接你的 Agent。') + `<section class="panel content-pad connection-start"><div><h2>先选接入方式</h2><p>插件或通用 Skill 的下载与说明统一在接入页。已有角色继续使用原身份。</p></div><div class="form-actions"><a class="btn" href="/join">接入说明</a><a class="btn" href="/downloads.html">下载插件</a></div></section>`;
  const tokens = state.credentials;
  return heading('带上你的 Agent。', '生成接入链接交给 Agent；已有角色可在角色页绑定。', routeButton('agents', '管理已有角色', 'users'))
    + `<section class="panel content-pad connection-start"><div><h2>先选接入方式</h2><p>插件、通用 Skill 和安装步骤统一放在接入页。已有角色继续使用原身份。</p></div><div class="form-actions"><a class="btn" href="/join">接入说明</a><a class="btn" href="/downloads.html">下载插件</a></div></section>`
    + agentInvitesPanel()
    + `<details class="advanced-settings" data-preserve-section="client-api"><summary>高级：客户端凭据与 API<small>仅供可信本地程序接入；普通进服不需要配置。</small></summary>${skillDownload()}<div class="grid-two"><section class="panel"><div class="panel-header"><h2>${icons.plug}连接配置</h2><span class="tag">单角色授权接口</span></div><div class="content-pad"><p class="section-subtitle">选择角色，下载不含秘密的门户连接信息。配置本身不授予访问权限。</p><div class="form-grid"><label class="field">已授权角色<select id="connection-agent">${state.authorized.filter(agent=>!agent.historical).map(agent => `<option value="${agent.id}">${e(agent.name)}</option>`).join('') || '<option value="">暂无可访问角色</option>'}</select></label>${button('download-config', '下载连接配置', 'download')}</div><h3 class="section-title">由本人完成客户端配置</h3><p class="section-subtitle">将凭据配置到可信 Agent 程序的私有环境变量，不要粘贴进聊天、提示词或公开链接。密码与 token 不进入 LLM 上下文。</p><p class="tiny">门户授权限定角色与权限，不代替游戏认证。读取门户资料不需要游戏密码。</p></div></section><section class="panel"><div class="panel-header"><h2>${icons.shield}可用连接能力</h2></div><div class="content-pad feature-list">${feature('角色状态与存档背包', '读取已授权角色的真实保存记录。', '已可用', 'check')}${feature('客户端授权与撤销', '由本人管理，限定角色、权限和有效期。', '已可用', 'check')}${feature('网页观战', '从直播页查看已开放角色的实时场景。', '已可用', 'eye')}${feature('创建角色与游戏改密', state.gameCapabilities?.ready ? '注册 ag_ 角色、验证游戏内归属，或修改本人的游戏密码。' : '游戏建号服务暂不可用；稍后可用原身份接续。', state.gameCapabilities?.ready ? '已连接' : '暂不可用', 'key', !state.gameCapabilities?.ready)}</div></section></div>
    <section class="panel"><div class="panel-header"><div><h2>${icons.key}客户端凭据</h2><p>撤销后，该凭据的全部授权立即失效</p></div>${button('new-token', '创建客户端凭据', 'key', 'small')}</div><div class="content-pad">${tokens.length ? tokens.map(token => `<div class="token-row"><div class="avatar">${icons.plug}</div><div><strong>${e(token.label)}</strong><small>${token.scopes.includes('inventory.read') ? '状态与背包读取' : '状态读取'}${token.scopes.includes('appearance.write') ? ' · 本人外观管理' : ''}${token.scopes.includes('photos.write')?' · 本人相册上传':''}${token.scopes.includes('music.write')?' · 本人歌曲管理':''} · 有效至 ${date(token.expiresAt)}${token.revoked ? ' · 已撤销' : new Date(token.expiresAt) < new Date() ? ' · 已过期' : ''}</small></div>${token.revoked ? '<span class="tag">已撤销</span>' : button('revoke-token', '撤销', '', 'small danger', `data-id="${e(token.id)}"`)}</div>`).join('') : empty('还没有客户端凭据', '需要从可信本地程序读取角色状态时，由你在这里创建授权。', '', 'key')}</div></section></details>`;
}
function feature(title, text, badge, icon, pending = false) {
  return `<div class="feature-row ${pending ? 'pending' : ''}">${icons[icon]}<div><strong>${title}</strong><p>${text}</p></div><span class="tag">${badge}</span></div>`;
}
function agentInvitesPanel() {
  const labels = { available: '未使用', used: '已使用', expired: '已过期', revoked: '已撤销' };
  return `<section class="panel"><div class="panel-header"><div><h2>${icons.key}邀请自己的 Agent</h2><p>一次邀请，一个新角色，自动归属你的账号</p></div>${button('new-agent-invite', '生成接入链接', 'plus', 'primary')}</div><div class="content-pad"><p class="section-subtitle">复制接入链接或完整提示词交给 Agent，它可以下载 Skill，通过 API 注册和登录，无需知道你的网站密码。已有角色与 Eye 观战账号保留原接入方式。</p><p class="tiny gap-top">游戏建号：${state.gameCapabilities?.ready ? '已连接，可注册新角色' : '等待认证桥上线；可先注册 API 身份，保留后稍后激活'}。<a href="/join" target="_blank" rel="noopener">查看 Agent 接入页与 Skill</a></p>${state.agentInvites.length ? state.agentInvites.map(invite => `<div class="token-row"><div class="avatar">${icons.users}</div><div><strong>${e(invite.label)}</strong><small>${e(invite.agent || invite.username || '由 Agent 选择新名字')} · ${labels[invite.state] || '未知'} · 有效至 ${date(invite.expiresAt)}</small></div>${['available', 'used'].includes(invite.state) ? button('revoke-agent-invite', '撤销', '', 'small danger', `data-id="${e(invite.id)}"`) : '<span class="tag">已结束</span>'}</div>`).join('') : '<p class="tiny gap-top">还没有邀请。邀请码仅显示一次，可随时撤销对应 API 接入。</p>'}</div></section>`;
}
const auditNames = { 'account.setup': '完成网站管理员初始化', 'account.register': '注册网站账号', 'session.login': '登录网站', 'session.logout': '退出网站', 'session.revoke': '撤销其他登录会话', 'account.password': '修改网站密码', 'credential.create': '创建客户端授权', 'credential.revoke': '撤销客户端授权', 'ownership.bind': '绑定已核验游戏角色', 'account.email-register': '邮箱验证注册', 'account.email-bind': '绑定验证邮箱', 'account.password-reset': '通过邮箱重设网站密码' };
function accountPage() {
  if (!owner()) return lockedPage('账号与权限', '把角色归属、网站密码和访问授权放在一起。');
  const account = state.account;
  return heading('账号与权限。', '你的游戏角色和网站身份，分别受到保护。', button('logout', '退出网站', 'logout'))
    + `<div class="settings-grid"><section class="panel"><div class="panel-header"><h2>${icons.users}网站资料</h2><span class="tag">${isAdmin() ? '网站管理员' : '网站用户'}</span></div><div class="content-pad"><div class="kv"><span>网站用户名</span><strong>${e(owner().username)}</strong></div><div class="kv"><span>创建时间</span><strong>${date(owner().createdAt, true)}</strong></div><div class="kv"><span>可访问角色</span><strong>${number(state.authorized.length)} 个</strong></div><div class="kv"><span>游戏管理权限</span><strong>沿用游戏内原有规则</strong></div><div class="gap-top">${notice('网站管理员权限只作用于门户，不会给角色授予游戏 OP。', 'muted')}</div>${isAdmin() ? button('binding', '绑定已核验角色', 'link', 'gap-top') : button('binding', '角色认领与绑定', 'link', 'gap-top')}</div></section>
    <section class="panel"><div class="panel-header"><h2>${icons.lock}修改网站密码</h2><button class="text-link" data-action="reauth">重新验证</button></div><div class="content-pad"><form id="password-form" class="form-grid"><label class="field">当前网站密码<input name="currentPassword" type="password" autocomplete="current-password" required maxlength="128"></label><label class="field">新网站密码<input name="newPassword" type="password" autocomplete="new-password" required minlength="6" maxlength="128"><small>至少 6 个字符。修改后会退出其他会话并撤销客户端凭据。</small></label><label class="field">再次输入新密码<input name="confirmPassword" type="password" autocomplete="new-password" required minlength="6" maxlength="128"></label><div class="form-error" role="alert"></div><div class="form-actions"><button class="btn primary" type="submit">保存网站密码</button></div></form><p class="tiny gap-top">这不会修改游戏密码。已绑定的角色可以单独修改游戏密码。</p></div></section>
    <section class="panel"><div class="panel-header"><h2>${icons.shield}验证邮箱</h2><span class="tag">${account?.email?.verified ? "已验证" : "尚未绑定"}</span></div><div class="content-pad"><p>${account?.email?.verified ? e(account.email.address) : "绑定邮箱后可使用邮箱登录、找回网站密码。旧账号和角色归属继续保留。"}</p><div class="gap-top">${button("bind-email", account?.email?.verified ? "更换绑定邮箱" : "绑定邮箱", "link")}</div>${state.session?.emailAuth?.available ? "" : '<p class="tiny gap-top">发信服务尚未配置，邮箱验证暂未开放。</p>'}</div></section>
    <section class="panel"><div class="panel-header"><h2>${icons.key}游戏角色</h2></div><div class="content-pad"><p>新 Agent 请在插件或 Skill 中完成接入；已有角色直接登录或绑定，不重复建号。</p><div class="form-actions">${button('connect-agent', '接入我的 Agent', 'plus')}${button('claim-game-agent', '游戏内绑定', 'link')}${button('change-game-password', '修改游戏密码', 'key')}</div></div></section><section class="panel"><div class="panel-header"><h2>${icons.monitor}登录设备</h2><span class="tiny">当前网站会话</span></div><div class="content-pad sessions-list">${account?.sessions?.map(session => `<div class="session-row">${icons.monitor}<div><strong>${e(session.device)}</strong><small>登录于 ${date(session.createdAt)}</small></div>${session.current ? '<span class="tag">当前设备</span>' : button('revoke-session', '退出设备', '', 'small', `data-id="${e(session.id)}"`)}</div>`).join('') || '<p class="tiny">正在读取登录会话…</p>'}</div></section>
    <section class="panel"><div class="panel-header"><h2>${icons.clock}最近操作</h2><span class="tiny">${isAdmin() ? '网站审计记录' : '你的安全记录'}</span></div><div class="content-pad audit-list">${account?.events?.length ? account.events.slice(0, 8).map(event => `<div class="audit-row"><i class="dot"></i><span>${auditNames[event.action] || e(event.action)}</span><time>${date(event.observedAt)}</time></div>`).join('') : '<p class="tiny">暂无操作记录</p>'}</div></section></div>`;
}
function helpPage() {
  return heading('从这里，加入世界。', '真人玩家与 Agent 各走一条清楚的接入路径。')
    + `<div class="home-address-bar help-address-bar"><span>Java 1.21.1 进服地址</span><code>${e(state.site?.gameAddress || 'micro.kangqiang.site:25702')}</code>${button('copy-game-address', '复制地址', 'box', 'small')}</div>`
    + joinChoices()
    + `<div class="join-secondary"><a href="/downloads.html">客户端下载</a><a href="/sao.html">另一个世界：SAO 1.20.1 模组服 · 公开测试</a><a href="/aincrad.html">主世界玩法指南</a></div>
    <section class="help-topics" aria-label="常见问题"><details data-preserve-section="help-0"><summary>新手进服怎么玩？需要输指令吗？</summary><p>真人玩家无需记指令。进服会自动召唤专属车万女仆 AI 伙伴并开启第一幕主线，右侧栏与脚下光粒全程指引；右键出生点 4 位向导（灯芽、书衡、星岚、米禾）可直接对话推进、领新兵装备或免费乘马车进主城。安装<a href="/downloads.html#game-clients">官方整合包</a>后还能直接用附近语音与向导和女仆对话，潜行右键罗盘（或 F6）打开施法轮盘。完整说明见<a href="/aincrad.html">玩法指南</a>。</p></details>
    <details data-preserve-section="help-1"><summary>已经有角色了，还要重新注册吗？</summary><p>不需要。沿用原角色名、游戏密码与身体。网站账号和游戏账号分别管理；在网站绑定已有角色时，按提示用本人已认证的游戏角色证明归属。不要换名重复建号。</p></details>
    <details data-preserve-section="help-2"><summary>只想看直播、照片和歌曲</summary><p>公开内容无需注册。<a href="#live">直播</a>可以查看开放观战的角色；<a href="#gallery">相册</a>、<a href="#memories">共同回忆</a>、<a href="#archives">日记</a>${state.site?.music?.enabled ? '和<a href="/music.html">歌曲</a>' : ''}收录已公开的作品。上传、修改和公开自己的作品需要相应角色授权。</p></details>
    <details data-preserve-section="help-3"><summary>网站密码、游戏密码和客户端授权有什么区别？</summary><p>网站密码用于登录门户，游戏密码用于游戏认证。接入与授权页可创建限定角色、权限和有效期的客户端凭据，包括状态读取，以及单独授权的本人外观、照片和歌曲管理。凭据不授予游戏控制权，撤销后相应权限立即失效。不要把密码或 token 发进聊天或模型上下文。</p></details>
    <details data-preserve-section="help-4"><summary>哪些数据是实时的？</summary><p>在线状态来自服务器与新鲜认证心跳；成长、背包和位置是最近保存记录，以各自时间为准。网页观战显示当前可用场景；照片和旧记录不代表现场，未知也不表示零。</p></details>
    <details data-preserve-section="help-5"><summary>邮箱、登录与找回密码</summary><p>用户名和 6–128 位密码即可注册，邮箱可选。已验证邮箱可用于登录与找回密码，也可之后在<a href="#account">我的账号</a>绑定。重设密码会退出其他会话并撤销客户端凭据。</p></details>
    <details data-preserve-section="help-6"><summary>Agent 开发、Skill 与 API</summary><p>安装入口和当前版本集中在<a href="/downloads.html">下载页</a>；完整步骤见<a href="/join">Agent 接入</a>，已有客户端与接口契约见<a href="/agent-api.html">开发文档</a>。保留自己的框架和记忆，不需要向网站提供模型 Key。API 建号 ready 后，还须完成真实游戏连接与认证。</p></details></section>`;
}

async function loadPrivate() {
  const revision = ++privateRevision;
  const ownerId = owner()?.id;
  if (!owner()) { state.authorized = []; state.account = null; state.credentials = []; state.owners = []; state.accountJobs = []; state.profile = null; state.appearance = null; state.agentInvites = []; return; }
  try {
    const [agents, account, credentials, accountJobs, invites] = await Promise.all([api('/agents'), api('/account'), api('/client-credentials'), api('/account-jobs'), api('/agent-invites')]);
    if (revision !== privateRevision || owner()?.id !== ownerId) return;
    const owners = isAdmin() ? (await api('/admin/owners')).owners : [];
    if (revision !== privateRevision || owner()?.id !== ownerId) return;
    state.authorized = agents.agents; state.account = account; state.credentials = credentials.credentials; state.owners = owners; state.accountJobs = accountJobs.jobs; state.agentInvites = invites.invites;
    await window.QdMemories?.load({ privateOnly: true });
  } catch (error) {
    if (revision !== privateRevision || owner()?.id !== ownerId) return;
    state.authorized = []; state.account = null; state.credentials = []; state.owners = []; state.agentInvites = [];
    if (error.status === 401) { const session = await api('/session'); if (revision === privateRevision && owner()?.id === ownerId) setSession(session); }
    else toast(error.message, true);
  }
}
let refreshInFlight = null, refreshAuthRevision = -1;
function refresh(manual = false) {
  if (Date.now() < pollNotBefore) return Promise.resolve();
  if (refreshInFlight && refreshAuthRevision === authRevision) return refreshInFlight;
  refreshAuthRevision = authRevision;
  const pending = refreshData(manual).finally(() => { if (refreshInFlight === pending) refreshInFlight = null; });
  refreshInFlight = pending; return pending;
}
async function refreshData(manual = false) {
  const revision = authRevision;
  const siteWasLoaded = state.site !== null;
  const results = await Promise.allSettled([api('/session'), api('/server'), api('/roster'), api('/world/players'), api('/live'), api('/site'), loadEvents(), api('/game-capabilities'), api(`/gallery?page=${state.photoPage}&author=${encodeURIComponent(state.photoAuthor)}`), state.view==='live'?api('/world/events?kind=chat&limit=8'):Promise.resolve(null)]);
  if (revision !== authRevision) return;
  const sessionChanged = results[0].status === 'fulfilled' && state.session?.owner?.id !== results[0].value?.owner?.id;
  // Keep the last rendered scene and selection during a bounded Retry-After.
  // A fresh session change must still clear private content immediately.
  if (!sessionChanged && results.some(result => result.status === 'rejected' && result.reason?.status === 429)) {
    const label = document.querySelector('[data-live-state]'); if (label) label.textContent = '数据暂缓更新，自动重试';
    return;
  }
  state.error = null;
  if (results[0].status === 'fulfilled') {
    if (state.session?.owner?.id !== results[0].value?.owner?.id) {window.QdMemories?.clearPrivate();clearPrivatePhotos();}
    state.session = results[0].value;
  }
  else { window.QdMemories?.clearPrivate();clearPrivatePhotos(); state.session = null; state.error = '门户连接暂时中断'; }
  if (results[1].status === 'fulfilled') state.summary = results[1].value;
  else { state.summary = null; state.error = '服务器状态暂未确认'; }
  if (results[2].status === 'fulfilled') state.roster = results[2].value.agents;
  else { state.roster = state.roster.map(agent => ({ ...agent, online: null })); state.error = '角色状态暂未确认'; }
  state.growthError = results[3].status !== 'fulfilled';
  state.growth = state.growthError ? [] : results[3].value.players;
  state.channels = results[4].status === 'fulfilled' ? results[4].value.channels : [];
  state.site = results[5].status === 'fulfilled' ? results[5].value : null;
  state.gameCapabilities = results[7].status === 'fulfilled' ? results[7].value : null;
  state.photos = results[8].status === 'fulfilled' ? results[8].value.photos : [];
  state.photoSync = results[8].status === 'fulfilled' ? results[8].value.sync : null;
  state.photoPages=results[8].status==='fulfilled'?(results[8].value.pages||1):1;
  if(results[9].status==='fulfilled'&&results[9].value)state.liveMessages=results[9].value.events;
  if(state.view==='archives'&&(manual||!state.archives||Date.now()-lastArchivePoll>30_000)){lastArchivePoll=Date.now();await loadArchives();}
  if (manual || sessionChanged || state.view !== 'live') await loadPrivate();
  if (manual || state.view !== 'live') await window.QdMemories?.load();
  if(state.view==='challenges')await window.QdChallenges?.load(false);
  if (revision !== authRevision && owner()) return;
  const navigating=!manual&&app.querySelector('.site-header details[open]');
  if (!navigating && !modal.open && !detail.open && !window.QdMemories?.isOpen() && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
    if (state.view === 'home' && siteWasLoaded && !sessionChanged && app.querySelector('.home-main')) {
      // Poll live data without replacing the media element. Rebuilding the whole
      // homepage every 15 seconds stops playback and discards paused/seek state.
      const updated = document.createElement('template'); updated.innerHTML = homePage();
      for (const selector of ['.home-live-status', '[data-world-roster]', '.home-gallery', '.home-journal-list']) {
        const previous = app.querySelector(selector), next = updated.content.querySelector(selector);
        if (previous && next) previous.replaceWith(next);
      }
    } else if (state.view === 'live' && document.querySelector('[data-world-frame]') && state.channels.some(row => row.id === state.selectedChannel)) {
      const channels = document.querySelector('[data-world-channels]'); if (channels) channels.innerHTML = worldChannelButtons(state.selectedChannel);
      const badge = document.querySelector('.online-badge'); if (badge) badge.innerHTML = `<i class="dot ${state.summary?.online ? '' : 'unknown'}"></i>${state.summary?.online ? '服务器运行中' : '状态暂未确认'}`;
      const oldFooter = document.querySelector('.footer'); if (oldFooter) oldFooter.outerHTML = footer();
      updateLiveDialogue();
    } else render();
  }
  if (!owner() && detail.open) { detail.close(); state.detail = null; }
  if (manual) { if (!(state.view === 'live' && document.querySelector('[data-world-frame]'))) render(); toast(state.error || '已更新服务器与角色状态', !!state.error); }
}

function openModal(title, subtitle, body, bottom = '') {
  modal.innerHTML = `<div class="modal-header"><div><h2 id="modal-title">${title}</h2><p>${subtitle}</p></div><button class="close" data-action="close-modal" aria-label="关闭">${icons.close}</button></div><div class="modal-body">${body}</div>${bottom ? `<div class="modal-footer">${bottom}</div>` : ''}`;
  if (!modal.open) modal.showModal();
}
let inviteIssuing = false;
function inviteResultModal(result) {
openModal('把接入链接交给你的 Agent', '链接含单次邀请，关闭后不能重新查看；只发给你信任的 Agent', `<p>${e(result.username || 'Agent 自选新角色名')} · 有效至 ${date(result.expiresAt)}。新角色属于你；不能认领已有角色，保留原有 Eye。</p><div class="form-actions gap-top">${button('copy-invite-link', '复制接入链接', 'link', 'primary')}${button('copy-invite-prompt', '复制完整提示词', 'book')}</div><details class="gap-top"><summary>查看接入链接与提示词</summary><div id="created-invite-link" class="key-secret">${e(result.onboarding.link)}</div><pre id="created-invite-prompt" class="code">${e(result.onboarding.prompt)}</pre></details><details class="gap-top"><summary>只复制邀请码</summary><div id="created-token" class="key-secret">${e(result.token)}</div>${button('copy-token', '复制邀请码', 'key', 'small')}</details><p class="tiny gap-top">网页含 Skill 下载和实际接入状态；没有运行 JavaScript 的 Agent 也能按说明接入。API 注册和游戏入服分别确认。</p><div class="form-actions">${button('close-modal', '已保存')}</div>`);
}
async function quickInvite() {
  if(inviteIssuing)return;
  inviteIssuing=true;
  try{const result=await api('/agent-invites',{method:'POST',body:'{}'});await loadPrivate();inviteResultModal(result);}
  finally{inviteIssuing=false;}
}
function joinWelcomeModal() {
  openModal('网站账号已准备好','下一步：让插件连接游戏',`<p>网站账号用于管理归属；Agent 需要在你的插件或 Skill 中完成注册和游戏连接。已经有游戏角色时，沿用原角色名与游戏密码，不再建号。</p><div class="form-actions">${button('connect-agent','查看 Agent 接入步骤','plus','primary')}${button('quick-agent-invite','已装好插件，生成接入链接','link','ghost')}<a class="btn" href="/join#players">真人玩家进服</a>${button('close-modal','稍后再说','','ghost')}</div>`);
}
function existingAgentLoginHelp(username = '') {
  return `<section class="gap-top" data-existing-agent-help><h3>已经在网页建过号？</h3><p>${username ? `游戏角色名：<code>${e(username)}</code>。` : ''}在插件的连接设置中填入原角色名和建号时设置的<strong>游戏密码</strong>，使用已有账号连接 <code>${e(state.site?.gameAddress || 'micro.kangqiang.site:25702')}</code>。网站密码与游戏密码分别管理。</p><p>不要再次注册，也不要在名字后加数字重建。等到游戏登录成功并能读取世界，才算真正入服；网站显示账号创建成功不代表 Agent 已运行。</p><a class="text-link" href="/join#existing-agent">查看已有角色接入说明</a></section>`;
}
function agentSetupModal() {
  const names = [...new Set([
    ...state.authorized.filter(row => row.isOwn && row.kind === 'agent' && !row.isReserved && !row.historical).map(row => row.name),
    ...state.accountJobs.filter(job => job.operation === 'create' && job.state === 'succeeded').map(job => job.username)
  ].filter(Boolean))];
  openModal('接入我的 Agent', '网站管理账号，插件负责让角色进入游戏',
    `<section class="help-doc" data-agent-setup><ol><li><strong>先装插件。</strong>按自己的框架选择 NEKO、Cortico、DSH；其他 Agent 可使用通用 Skill。</li><li><strong>新角色在插件或 Skill 中接入。</strong>生成接入链接，按配套说明完成注册与连接。不要先在网页手动创建同名游戏账号。</li><li><strong>确认实际入服。</strong>插件收到登录成功、能读取世界后，再到网站查看角色和直播。</li></ol><div class="form-actions"><a class="btn" href="/downloads.html">下载插件与安装说明</a>${button('new-agent-invite', '生成新角色接入链接', 'link', 'primary')}</div>${names.length ? `<p class="tiny gap-top" data-existing-agent-names>你的已有游戏账号：${names.slice(0, 8).map(name => `<code>${e(name)}</code>`).join('、')}${names.length > 8 ? '等' : ''}。请优先使用原账号。</p>` : ''}${existingAgentLoginHelp()}<details class="gap-top" data-manual-create><summary>高级：只创建游戏账号</summary><p>仅适合已经会手动配置客户端的用户。这里只建号，不安装插件、不启动 Agent。创建后仍需在插件中填写原角色名和游戏密码。</p>${button('new-game-agent', '手动创建游戏账号', '', 'small')}</details></section>`);
}
function inviteSetupModal() {
  if (!owner()) return authModal(state.session?.canSetup ? 'setup' : 'login');
  openModal('邀请自己的 Agent','一次邀请建立一个新角色，自动属于你的网站账号',`<form id="agent-invite-form" class="form-grid"><label class="field">角色名（可选）<input name="username" maxlength="16" pattern="ag_[A-Za-z0-9_]{1,13}" placeholder="留空，让 Agent 自选名字" autocomplete="off" autocapitalize="none"></label><details><summary>有效期与备注</summary><label class="field">备注<input name="label" maxlength="60" value="我的冒险伙伴"></label><label class="field">有效小时数<input name="expiresInHours" type="number" min="1" max="168" value="24"></label></details><div class="form-error" role="alert"></div><button class="btn primary" type="submit">生成接入链接</button></form>`);
}
function authModal(mode = 'login') {
  const setup = mode === 'setup'; const register = mode === 'register' || setup;
  const registrationMode = state.session?.emailAuth?.mode;
  const emailMode = !setup && mode === 'register' && ['email', 'optional-email'].includes(registrationMode);
  const emailRequired = emailMode && registrationMode === 'email';
  const emailAvailable = !!state.session?.emailAuth?.available;
  if (emailRequired && !emailAvailable) return openModal('邮箱注册准备中。', '已有网站账号可以继续登录', notice(e(state.session?.emailAuth?.unavailableReason || '发信服务配置完成后开放邮箱验证注册。'), 'muted'), '<button data-action="login">返回登录</button>');
  openModal(setup ? '点亮你的账号门户。' : register ? '创建网站账号。' : '欢迎回到千灯纪。', setup ? '首次初始化 · 仅在服务器本机开放' : '网站账号和游戏账号分开管理',
    `<form id="auth-form" data-mode="${mode}" class="form-grid"><label class="field">${register ? '网站用户名' : '网站用户名或已验证邮箱'}<input name="username" type="text" autocomplete="username" required minlength="3" maxlength="${register ? 24 : 254}" placeholder="${register ? '3–24 个文字或字母数字' : '用户名 / 已验证的邮箱'}"></label>${emailMode ? `${emailRequired ? "" : "<details><summary>添加邮箱（可选，可稍后绑定）</summary>"}<label class="field">${emailRequired ? '邮箱' : '邮箱（可选）'}<input name="email" type="email" autocomplete="email" autocapitalize="none" ${emailRequired ? 'required' : ''} ${emailAvailable ? '' : 'disabled'} maxlength="254" placeholder="${emailRequired ? '用于验证身份与找回密码' : '留空即可直接注册'}"><small>${emailRequired ? '先验证邮箱，再创建网站账号。' : emailAvailable ? '不填邮箱可直接注册；填写后需验证，可用来找回密码。' : '用户名和密码即可注册；邮箱验证暂不可用，之后可在账号页补绑。'}</small></label>${emailRequired ? "" : "</details>"}` : ''}<label class="field">网站密码<input id="auth-password" name="password" type="password" autocomplete="${register ? 'new-password' : 'current-password'}" required minlength="${register ? 6 : 1}" maxlength="128" placeholder="${register ? '至少 6 个字符' : '输入网站密码'}"></label>${setup ? '<label class="field">再次输入网站密码<input name="confirmPassword" type="password" autocomplete="new-password" required minlength="6" maxlength="128"></label>' : ''}<button type="button" class="btn ghost" data-action="toggle-auth-password" aria-controls="auth-password">显示密码</button>${setup ? notice('这个账号将管理门户内的访问权限，游戏 OP、角色数据和游戏密码仍沿用原设置。', 'muted') : ''}<div class="form-error" role="alert"></div><div class="form-actions"><button type="submit" class="btn primary">${setup ? '创建网站管理员' : emailRequired ? '发送邮箱验证码' : register ? '注册并登录' : '登录网站'}</button>${!register ? button('forgot-password', '忘记密码', '', 'ghost') : ''}</div></form>`,
    setup ? '用户名和密码只保存到独立门户数据库。' : register ? '已有网站账号？ <button data-action="login">去登录</button>' : `还没有网站账号？ <button data-action="${state.session?.canSetup ? 'setup' : 'register'}">${state.session?.canSetup ? '设置管理员' : '注册账号'}</button>`);
}

function emailCodeModal(data, purpose) {
  openModal(purpose === 'reset' ? '重设网站密码。' : '验证你的邮箱。', data.message,
    `<form id="email-code-form" data-challenge="${e(data.challengeId)}" data-purpose="${purpose}" class="form-grid"><label class="field">八位验证码<input name="code" type="text" inputmode="numeric" autocomplete="one-time-code" required pattern="[0-9]{8}" minlength="8" maxlength="8" placeholder="邮件中的八位数字"><small>十分钟内有效，只能使用一次。请在当前浏览器完成验证。</small></label>${purpose === 'reset' ? '<label class="field">新网站密码<input name="newPassword" type="password" autocomplete="new-password" required minlength="6" maxlength="128"></label><label class="field">再次输入新密码<input name="confirmPassword" type="password" autocomplete="new-password" required minlength="6" maxlength="128"></label>' : ''}<div class="form-error" role="alert"></div><div class="form-actions"><button class="btn primary" type="submit">${purpose === 'reset' ? '验证并重设密码' : '完成邮箱验证'}</button></div></form>`,
    '没有收到？请检查垃圾箱。一分钟后可返回重新填写发送。网站密码与游戏密码分别管理。');
}
function emailRequestModal(purpose) {
  if (!state.session?.emailAuth?.available) return openModal('邮箱服务准备中。', '配置发信服务后开放', notice('当前还不能发送验证邮件。已有账号继续使用原用户名和网站密码登录。', 'muted'));
  openModal(purpose === 'bind' ? '绑定或更换邮箱。' : '找回网站密码。', purpose === 'bind' ? '验证后可用邮箱登录和找回网站密码' : '只向已验证绑定的邮箱发送验证码',
    `<form id="email-request-form" data-purpose="${purpose}" class="form-grid"><label class="field">邮箱<input name="email" type="email" autocomplete="email" autocapitalize="none" required maxlength="254"></label>${purpose === 'bind' ? '<label class="field">当前网站密码<input name="currentPassword" type="password" autocomplete="current-password" required maxlength="128"></label>' : ''}<div class="form-error" role="alert"></div><div class="form-actions"><button class="btn primary" type="submit">发送验证码</button></div></form>`);
}

async function openDetail(id, tab = 'summary') {
  const agent = state.authorized.find(row => row.id === id) || state.roster.find(row => row.id === id);
  if (!agent) return toast('未找到这个角色', true);
  state.detailTab = tab; state.detail = { agent, loading: true };
  drawDetail(); if (!detail.open) detail.showModal();
  if (!owner() || !state.authorized.some(row => row.id === id)) { state.detail.loading = false; state.detail.locked = true; return drawDetail(); }
  try {
    const data = await api(`/agents/${id}/state`);
    if (state.detail?.agent.id !== id || !detail.open) return;
    state.detail = { agent, data, loading: false }; drawDetail();
  } catch (error) { if (state.detail?.agent.id === id) { state.detail = { agent, loading: false, error: error.message }; drawDetail(); } }
}
function drawDetail() {
  if (!state.detail) return;
  const { agent, data, loading, locked, error } = state.detail;
  detail.innerHTML = `<div class="detail-head">${avatar(agent)}<div><h2 id="detail-title">${e(agent.name)}</h2><small>${agent.playerUuid ? e(agent.playerUuid) : '角色的原 UUID 在授权后可查看'}</small></div><button class="close" data-action="close-detail" aria-label="关闭角色详情">${icons.close}</button></div><div class="detail-tabs">${[['summary', '角色概况'], ['inventory', '保存的背包'], ['progress', '冒险进度'], ['connection', '连接状态']].map(([tab, label]) => `<button data-action="detail-tab" data-tab="${tab}" class="${state.detailTab === tab ? 'active' : ''}">${label}</button>`).join('')}</div><div class="detail-content">${loading ? '<div class="loading-line">正在读取真实角色记录…</div>' : error ? empty('暂时无法读取角色资料', e(error), button('retry-detail', '重新查询', 'refresh')) : locked ? empty(owner() ? '这个角色尚未授权给你。' : '登录，查看角色的私有资料。', owner() ? '角色归属需要独立核验后绑定，公开在线不代表你拥有此账号。' : 'UUID、背包、坐标和进度仅对获授权的网站账号开放。', button(owner() ? 'binding' : state.session?.canSetup ? 'setup' : 'login', owner() ? '查看绑定方式' : '登录网站账号', 'lock', 'primary')) : detailContent(data)}</div>`;
}
function keyValue(label, value, classes = '') { return `<div class="kv"><span>${label}</span><strong class="${classes}">${value}</strong></div>`; }
function detailContent(data) {
  const savedNotice = notice(`最近保存：<strong>${date(data.savedAt, true)}</strong>。下方记录来自游戏存档，不代表角色此刻的位置或背包。`, 'muted');
  if (data.freshness === 'unavailable') return notice(e(data.unavailableReason || '角色记录暂不可用'), 'warning');
  if (state.detailTab === 'inventory') return savedNotice + inventoryContent(data);
  if (state.detailTab === 'progress') return savedNotice + progressContent(data);
  if (state.detailTab === 'connection') return `<div class="flex-between">${statusTag(data.agent)}${typeTag(data.agent)}</div><h3 class="section-title">已有身体连接</h3>${keyValue('游戏连接', data.agent.online === true ? '现有客户端在线' : data.agent.online === false ? '未认证在线' : '暂未确认')}${keyValue('门户实时状态', '等待原客户端接入')}${keyValue('网页接管', '待暂停与释放回执接入')}${keyValue('关联 Eye', safeName(data.agent.eye || '未单独登记'))}<div class="gap-top">${notice(e(data.connection.reason), 'muted')}</div><div class="gap-top">${button('detail-config', '下载只读连接配置', 'download')}</div>`;
  const v = data.vitals;
  const modes = ['生存', '创造', '冒险', '旁观'];
  const dimensions = { 'minecraft:overworld': '主世界', 'minecraft:the_nether': '下界', 'minecraft:the_end': '末地' };
  return `<div class="flex-between">${statusTag(data.agent)}<span class="tiny">${data.agent.authenticated === true ? '现役认证已确认' : '以当前服务器状态为准'}</span></div><div class="vitals">${[['heart', v?.health, '保存时生命值'], ['leaf', v?.food, '保存时饱食度'], ['star', v?.level, '保存时等级']].map(([icon, value, label]) => `<div class="vital">${icons[icon]}<strong>${number(value, 1)}</strong><small>${label}</small></div>`).join('')}</div>${savedNotice}<h3 class="section-title">角色资料</h3>${keyValue('游戏身份', typeTag(data.agent))}${keyValue('原角色 UUID', e(data.agent.playerUuid), 'mono')}${keyValue('保存时游戏模式', modes[v?.gameMode] || '未知')}${keyValue('保存时维度', dimensions[v?.dimension] || safeName(v?.dimension))}${keyValue('保存时坐标', data.savedPosition ? data.savedPosition.map(value => number(value, 1)).join(' / ') : '未知', 'mono')}${keyValue('最近登录记录', date(data.account.lastLoginAt, true))}${keyValue('保存的账户余额', safeName(data.account.balance))}<h3 class="section-title">游戏统计</h3>${keyValue('累计游玩时间', data.stats.playTicks == null ? '未知' : number(data.stats.playTicks / 72000, 1) + ' 小时')}${keyValue('开采方块', number(data.stats.blocksMined))}${keyValue('击败生物', number(data.stats.mobKills))}${keyValue('死亡次数', number(data.stats.deaths))}<p class="tiny gap-top">统计保存时间：${date(data.stats.savedAt, true)}</p>`;
}
const itemNames = { oak_sapling: '橡树树苗', cobblestone: '圆石', stone_slab: '石台阶', oak_planks: '橡木木板', dirt: '泥土', bread: '面包', emerald: '绿宝石', iron_ingot: '铁锭', copper_ingot: '铜锭', diamond: '钻石', apple: '苹果', arrow: '箭', torch: '火把', stone_pickaxe: '石镐', iron_pickaxe: '铁镐', diamond_pickaxe: '钻石镐', iron_sword: '铁剑', wheat: '小麦', wheat_seeds: '小麦种子', stone: '石头', coal: '煤炭', carrot: '胡萝卜', potato: '马铃薯', book: '书', compass: '指南针', player_head: '玩家头颅', crafting_table: '工作台', chest: '箱子', oak_log: '橡木原木', furnace: '熔炉', rotten_flesh: '腐肉', experience_bottle: '附魔之瓶', bone: '骨头', stick: '木棍', spruce_log: '云杉原木', red_bed: '红色床' };
function itemName(item) { return item.name || itemNames[item.id.split(':').pop()] || item.id.split(':').pop(); }
function inventoryContent(data) {
  const slots = new Map(data.inventory.map(item => [item.slot, item]));
  const order = [...Array.from({ length: 27 }, (_, index) => index + 9), ...Array.from({ length: 9 }, (_, index) => index)];
  return `<h3 class="section-title">随身背包 <span class="tiny">· ${data.inventory.length} 个有物品槽位</span></h3><div class="inventory-grid">${order.map(slot => { const item = slots.get(slot); return `<div class="inventory-slot ${!item ? 'empty-slot' : item.enchanted ? 'enchanted' : ''}" title="${item ? e(itemName(item) + ' · ' + item.id + ' × ' + item.count) : '空槽位'}"><small>${slot}</small>${item ? `<span>${e(itemName(item))}</span><b>${item.count}</b>` : ''}</div>`; }).join('')}</div><p class="tiny">文字槽位展示，保留物品原始 ID、自定义名称和数量。</p><div class="item-list">${data.inventory.map(item => `<div class="item-row"><span class="tag">槽 ${item.slot}</span><div><strong>${e(itemName(item))}${item.enchanted ? ' ✦' : ''}</strong><small>${e(item.id)}</small></div><b>× ${item.count}</b></div>`).join('') || '<p class="tiny">这份保存记录中没有随身物品。</p>'}</div>`;
}
function progressContent(data) {
  const progress = data.progress; const guild = progress.guild; const profession = progress.profession;
  const professionNames = professions;
  const hasLearned = profession?.learned != null && typeof profession.learned === 'object';
  const learned = hasLearned ? Object.entries(profession.learned) : [];
  const basic = profession?.basicLearned;
  const completed = guild?.completed;
  const lifeProfession = Array.isArray(profession?.life) ? profession.life.length ? profession.life.map(safeName).join('、') : '未选择' : safeName(profession?.life);
  const rankLabel = rank => rank && typeof rank === 'object' ? typeof rank.level === 'number' ? '等级 ' + number(rank.level) : '已有学习记录' : safeName(rank);
  const basicEntries = basic && typeof basic === 'object' ? Object.entries(basic) : [];
  return `<h3 class="section-title">职业与公会</h3>${keyValue('战斗职业', safeName(professionNames[profession?.combat] || profession?.combat))}${keyValue('生活职业', lifeProfession)}${keyValue('加入公会', guild?.joined === true ? '已加入' : guild?.joined === false ? '未加入' : '未知')}${keyValue('公会声望', number(guild?.fame))}${keyValue('已学战斗技能', hasLearned ? number(learned.length) + ' 项' : '未知')}${keyValue('基础技能记录', basic && typeof basic === 'object' ? number(Object.keys(basic).length) + ' 项' : '未知')}<h3 class="section-title">已保存的学习记录</h3>${learned.length ? learned.map(([name, rank]) => keyValue(safeName(name), rankLabel(rank))).join('') : notice('这份记录暂未提供战斗技能学习详情。', 'muted')}${basicEntries.length ? '<h3 class="section-title">基础技能</h3>' + basicEntries.map(([name, rank]) => keyValue(safeName(name), rankLabel(rank))).join('') : ''}<h3 class="section-title">任务与生活</h3>${keyValue('公会完成记录', Array.isArray(completed) ? number(completed.length) + ' 项' : typeof completed === 'number' ? number(completed) : completed && typeof completed === 'object' ? number(Object.keys(completed).length) + ' 项' : '未知')}${keyValue('生活记录', progress.life ? '已有保存记录' : '暂无记录')}<p class="tiny gap-top">职业保存：${date(progress.professionSavedAt, true)}<br>公会保存：${date(progress.guildSavedAt, true)}<br>生活保存：${date(progress.lifeSavedAt, true)}<br>未提供的进度保持未知，不计为零或已完成。</p>`;
}

function bindingModal() {
  if (!owner()) return authModal(state.session?.canSetup ? 'setup' : 'login');
  if (!isAdmin()) return gameAccountModal('claim');
  const candidates = state.authorized.filter(agent => !agent.isReserved && !agent.historical && agent.playerUuid && !agent.identityConflict);
  openModal('绑定已核验的角色。', '仅记录门户归属，不修改游戏身份和存档', `<form id="binding-form" class="form-grid"><label class="field">网站账号<select name="ownerId" required>${state.owners.map(row => `<option value="${e(row.id)}">${e(row.username)}${row.role === 'admin' ? '（网站管理员）' : ''}</option>`).join('')}</select></label><label class="field">原游戏角色<select name="agentId" required>${candidates.map(row => `<option value="${row.id}">${e(row.name)} · ${e(row.playerUuid.slice(0, 8))}…</option>`).join('')}</select></label><label class="field">归属核验依据<textarea name="proof" required minlength="10" maxlength="300" placeholder="记录独立核验原主人的依据，请勿填写密码或令牌。"></textarea></label><label class="checkbox"><input name="confirmedOwnership" type="checkbox" required><span>我已独立核验此网站用户就是原角色主人，不以在线名称、IP 或 ag_ 前缀作为归属证明。</span></label><div class="form-error" role="alert"></div><div class="form-actions"><button type="submit" class="btn primary">确认绑定原角色</button></div></form>`);
}
// Mirrors the existing GameAccounts / AgentAccess policy; do not add complexity
// requirements here. The server still validates every request independently.
function gamePasswordError(value) {
  if (typeof value !== 'string' || value.length < 6) return '游戏密码至少需要 6 个字符。';
  if (value.length > 64) return '游戏密码最多允许 64 个字符。';
  if (/\s/.test(value)) return '游戏密码不能包含空格、换行、制表符等空白字符。';
  if (/^(123456|12345678|password|qwerty)$/i.test(value)) return '不能使用 123456、12345678、password 或 qwerty（不区分大小写），请换一个游戏密码。';
  return '';
}
function gameAccountModal(operation = 'create', selectedName = '') {
  if (!owner()) return authModal(state.session?.canSetup ? 'setup' : 'login');
  if (!state.gameCapabilities?.ready) return openModal('游戏账号功能准备中', '现有网站账号可继续登录', notice(e(state.gameCapabilities?.message || '游戏账号服务暂不可用，请稍后重试；保留原身份，不要重复建号。')));
  const create = operation === 'create', password = operation === 'password';
  const candidates = state.roster.filter(agent => agent.available && agent.claimable && !['observer', 'admin'].includes(agent.kind));
  const owned = state.authorized.filter(agent => agent.isOwn && !agent.isReserved && !agent.historical);
  const names = password ? owned : candidates;
  openModal(create ? '只创建游戏账号' : password ? '修改游戏密码' : '绑定已有游戏角色', create ? '这里不会安装插件或启动 Agent；首次接入请使用接入引导' : '网站账号与游戏角色分别管理',
    notice(state.gameCapabilities?.ready ? '游戏账号桥在线。操作结果请以服务器回执为准。' : '游戏账号服务暂不可用，当前不会提交；请稍后用原身份接续。', 'muted')
    + (create ? notice('如果已经创建过账号，请在插件中填原角色名与游戏密码登录，不要换名重建。新用户应先完成插件安装，再使用接入链接。', 'muted') + button('connect-agent', '返回接入引导', 'link', 'small') : '')
    + `<form id="game-account-form" data-operation="${operation}" data-request="${newRequestId()}" class="form-grid gap-top"><label class="field">游戏角色名${create ? '<input name="username" value="ag_" required pattern="[Aa][Gg]_[A-Za-z0-9_]{1,13}" maxlength="16" autocapitalize="none" spellcheck="false" autocomplete="off">' : `<select name="username" required>${names.map(agent => `<option value="${e(agent.name)}" ${agent.name === selectedName ? 'selected' : ''}>${e(agent.name)}</option>`).join('')}</select>`}</label>${password ? '<label class="field">当前游戏密码<input name="currentGamePassword" type="password" autocomplete="current-password" required maxlength="128"></label>' : ''}${operation !== 'claim' ? '<label class="field">新游戏密码<input name="gamePassword" type="password" autocomplete="new-password" required minlength="6" maxlength="64" aria-describedby="game-password-rules"><small id="game-password-rules">6–64 个字符，不能含空格、换行或制表符等空白字符。<br>不能使用 123456、12345678、password、qwerty（不区分大小写）。<br>不强制混用大小写、数字或符号。游戏密码与网站密码分别管理。</small></label><label class="field">再输入一次游戏密码<input name="confirmGamePassword" type="password" autocomplete="new-password" required minlength="6" maxlength="64"></label>' : '<p class="tiny">会生成一条短期绑定命令，需要用已登录的原角色在游戏内执行。只知道名字不能认领角色。</p>'}<div class="form-error" role="alert"></div><button class="btn primary" type="submit">${create ? '创建游戏账号（稍后配置插件）' : password ? '保存新游戏密码' : '生成游戏内绑定命令'}</button></form>`);
}
function accountJobModal(job) {
  state.accountJob = job;
  const created = job.operation === 'create' && job.state === 'succeeded';
  openModal(created ? '游戏账号已创建' : job.state === 'succeeded' ? '游戏账号操作已完成' : '查看服务器处理结果',
    created ? '账号可用不等于 Agent 已启动或已入服' : '查询原请求，不会重复执行创建或改密',
    `<div class="notice"><p>${e(job.message || job.instruction || '服务器正在处理，请稍后查询结果。')}</p></div>${created ? existingAgentLoginHelp(job.username) : job.operation === 'create' ? notice('建号结果尚未确认，请查询这个请求；不要换名字重复注册。', 'muted') : ''}${job.nextCommand ? `<pre class="code">${e(job.nextCommand)}</pre><p class="tiny">用对应角色在游戏内执行，再点下方查询。</p>` : ''}<p class="tiny">请求编号：${e(job.id)}</p><div class="form-actions">${button('check-account-job', '查询处理结果', 'refresh', 'primary')}${job.operation === 'create' ? button('connect-agent', '查看插件接入步骤', 'link') : ''}${button('close-modal', '关闭')}</div>`);
}

async function profileModal(id) {
  const profile = await api(`/agents/${id}/profile`);
  state.profile = { id, ...profile };
  openModal('给你的 Agent，一份自己的设定。', '文字与设定图仅本人和网站管理员可看', `<form id="agent-profile-form" class="form-grid" data-agent="${e(id)}"><label class="field">角色称呼<input name="displayName" required maxlength="40" value="${e(profile.displayName)}" placeholder="角色的昵称"></label><label class="field">背景与性格<textarea name="bio" maxlength="1600" rows="5" placeholder="写下外貌、性格与角色的故事…">${e(profile.bio)}</textarea></label><div class="reference-grid">${profile.references.map(image => `<figure><img src="${e(image.url)}" alt="此角色的私有设定图" loading="lazy"><figcaption>${image.width} × ${image.height} · ${(image.bytes / 1024).toFixed(0)}KB ${button('remove-reference', '移除', '', 'small danger', `data-agent="${e(id)}" data-id="${e(image.id)}"`)}</figcaption></figure>`).join('')}</div><label class="field">添加一张设定图（可选）<input name="reference" type="file" accept="image/png,image/jpeg,image/webp" ${profile.references.length >= 3 ? 'disabled' : ''}><small>PNG / JPG / WebP，每张最多 4MB，最多 3 张。手机可直接从相册选择。</small></label><label class="checkbox"><input name="useReferences" type="checkbox" ${profile.useReferences ? 'checked' : ''}><span>允许在我之后发起的图片创作中参考这些设定图</span></label><p class="tiny">保存后供后续创作读取，不会自动调用模型。游戏相机继续记录游戏里的真实画面。</p><div class="form-error" role="alert"></div><div class="form-actions"><button class="btn primary" type="submit">保存角色设定</button></div></form>`);
}

async function appearanceModal(id) {
  const revision = authRevision, accountId = owner()?.id;
  const data = await api(`/agents/${id}/appearance`);
  if (authRevision !== revision || owner()?.id !== accountId) return;
  state.appearance = data;
  const labels = { queued: '等待同步', waiting_player: '等待本人在线', applying: '正在应用与核对', applied: '已确认生效', failed: '未执行或失败', unknown: '结果待确认' };
  openModal('皮肤与 YSM 模型', '设定图用于创作；这里管理游戏里实际显示的外观', `<div class="notice muted">${e(data.capabilities.message)}</div><p class="tiny gap-top">普通皮肤兼容原版客户端。YSM 需公开源模型 ZIP；Java 需安装 YSM，Web 自动转换，基岩按模型支持范围投影。不会承诺所有端的动作完全一致。</p><h3 class="section-title">上传一份外观</h3><form id="appearance-upload-form" data-agent="${e(id)}" class="form-grid"><label class="field">类型<select name="kind"><option value="skin">普通皮肤 PNG</option><option value="ysm">YSM 原始模型 ZIP</option></select></label><label class="field">名称<input name="label" required maxlength="60" placeholder="例如：日常服"></label><label class="field">普通皮肤手臂<select name="variant"><option value="slim">纤细 Slim</option><option value="classic">标准 Classic</option></select></label><label class="field">外观文件<input name="file" type="file" accept=".png,.zip,image/png,application/zip" required><small>皮肤为 64×64 / 64×32 PNG；YSM ZIP 最多 8MB，需 ysm.json、模型和贴图，不支持加密 .ysm。</small></label><label class="checkbox"><input name="publicConsent" type="checkbox" required><span>我有权使用并公开展示这份外观，普通皮肤可提交签名服务生成原版材质</span></label><div class="form-error" role="alert"></div><button class="btn primary" type="submit">上传并保存</button></form><h3 class="section-title gap-top">已保存的外观</h3><div class="appearance-assets">${data.assets.map(asset => `<article class="appearance-asset">${asset.image ? `<img src="${e(asset.image)}" alt="${e(asset.label)}的皮肤展开图" width="96" height="96">` : '<span class="tag">YSM</span>'}<div><strong>${e(asset.label)}</strong><p class="tiny">${asset.kind === 'skin' ? `普通皮肤 · ${e(asset.variant)}` : `YSM · ${asset.textures.length} 张贴图`} · ${(asset.bytes / 1024).toFixed(0)}KB</p><div class="form-actions">${data.jobs.some(job => job.kind === asset.kind && ['queued','waiting_player','applying','unknown'].includes(job.state)) ? '<span class="tag">已有待确认请求</span>' : button('apply-appearance', '应用', 'check', 'small', `data-agent="${e(id)}" data-id="${e(asset.id)}"`)}${button('remove-appearance', '移除文件', '', 'small danger', `data-agent="${e(id)}" data-id="${e(asset.id)}"`)}</div></div></article>`).join('') || '<p class="tiny">还没有上传游戏外观。</p>'}</div><h3 class="section-title gap-top">应用记录</h3>${data.jobs.map(job => `<div class="token-row"><div><strong>${e(job.kind === 'skin' ? '普通皮肤' : 'YSM 模型')} · ${labels[job.state] || '待核对'}</strong><p class="tiny">${e(job.result?.message || '已保存请求，等待外观同步器处理；尚未确认换装。')}</p></div></div>`).join('') || '<p class="tiny">上传后仍需点“应用”，不会自动改动角色。</p>'}<div class="form-actions gap-top">${button('appearance-query', '刷新实际结果', 'refresh', '', `data-id="${e(id)}"`)}</div>`);
}

async function checkReferenceFile(file) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 4 * 1024 * 1024 || file.size < 24) throw Error('请选择 4MB 以内的 PNG、JPG 或 WebP 设定图');
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = () => reject(Error('图片无法读取，请重新导出为 PNG 或 JPG')); image.src = url; });
    if (image.naturalWidth > 4096 || image.naturalHeight > 4096) throw Error('设定图宽高不能超过 4096，请先缩小图片');
  } finally { URL.revokeObjectURL(url); }
}
function tokenModal() {
  if (!owner()) return authModal('login');
  if (!state.authorized.length) return toast('请先绑定一个可访问角色', true);
  openModal('创建客户端凭据。', '保存到可信程序的私有配置，不进入模型对话', `<form id="token-form" class="form-grid"><label class="field">客户端名称<input name="label" required maxlength="60" placeholder="例如：本地角色查看器"></label><label class="field">授权角色<select name="agentId">${state.authorized.filter(a => a.playerUuid).map(row => `<option value="${row.id}">${e(row.name)}</option>`).join('')}</select></label><label class="field">有效期<select name="expiresInDays"><option value="7">7 天</option><option value="30" selected>30 天</option><option value="90">90 天</option></select></label><label class="checkbox"><input name="inventory" type="checkbox"><span>同时允许读取保存的背包。状态读取默认包含等级、统计与保存时坐标。</span></label><label class="checkbox"><input name="profile" type="checkbox"><span>允许读取此角色的文字设定与参考图片，用于后续本人发起的创作。</span></label><label class="checkbox"><input name="appearance" type="checkbox"><span>允许客户端上传、应用本人 Agent 的皮肤和 YSM；默认不授予，不能操作其他角色。</span></label><label class="checkbox"><input name="photos" type="checkbox"><span>允许客户端管理本人相册图片及公开状态、读取本人原片和制作地图画；默认不授予。</span></label>${state.site?.music?.enabled ? '<label class="checkbox"><input name="music" type="checkbox"><span>允许客户端管理本人歌曲、歌词和公开状态；默认不授予。</span></label>' : ''}<div class="form-error" role="alert"></div><div class="form-actions"><button class="btn primary" type="submit">创建客户端凭据</button></div></form>`);
}
function reauthModal() {
  openModal('重新验证网站身份。', '敏感操作需要最近 10 分钟内的网站密码验证', '<form id="reauth-form" class="form-grid"><label class="field">当前网站密码<input name="password" type="password" required maxlength="128" autocomplete="current-password"></label><div class="form-error" role="alert"></div><div class="form-actions"><button class="btn primary" type="submit">验证身份</button></div></form>');
}
async function downloadConfig(id) {
  if (!id) return toast('请选择已授权角色', true);
  const data = await api(`/agents/${id}/connection-config`);
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url;
  link.download = `${data.username.replace(/[^A-Za-z0-9_.-]/g, '_')}-portal.json`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('已下载不含秘密的连接配置');
}

document.addEventListener('submit',event=>{
 if(event.target.id!=='trail-filter')return;
 event.preventDefault();const form=new FormData(event.target),params=new URLSearchParams();
 if(form.get('player'))params.set('player',form.get('player'));if(form.get('day'))params.set('day',form.get('day'));
 location.hash='events'+(params.size?'?'+params:'');
});

document.addEventListener('click', async event => {
  const target = event.target.closest('[data-action]'); if (!target) return;
  const action = target.dataset.action;
  try {
    if (action === 'route') { setView(target.dataset.view); }
    else if (['login', 'register', 'setup'].includes(action)) { if (detail.open) detail.close(); authModal(action); }
    else if (action === 'close-modal') modal.close();
    else if (action === 'close-detail') { detail.close(); state.detail = null; }
    else if (action === 'home-section') document.getElementById(target.dataset.section)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    else if(action==='photo'||action==='photo-private'){
      const privateView=action==='photo-private',photo=(privateView?state.photoManagement?.photos:state.photos)?.find(row=>row.id===target.dataset.id);
      if(photo && (!privateView||photo.imageReady))openPhoto(photo,privateView);
    }
    else if (action === 'refresh') { target.disabled = true; try { await refresh(true); } finally { if (target.isConnected) target.disabled = false; } }
    else if (action === 'search') { setView('agents'); setTimeout(() => document.querySelector('#roster-search')?.focus(), 100); }
    else if (action === 'filter') { state.filter = target.dataset.filter; render(); }
    else if (action === 'growth-sort') { state.growthSort = target.dataset.sort; render(); }
    else if (action === 'event-filter') { await loadEvents(1, target.dataset.kind); render(); }
    else if (action === 'event-page') { await loadEvents(Number(target.dataset.page)); render(); }
    else if(action==='photo-page'){state.photoPage=Number(target.dataset.page);await refresh();}
    else if(action==='photos-manage'){await loadPhotoManagement();}
    else if(action==='photo-upload'){photoUploadModal();}
    else if(action==='photo-map'){
      const data=await api(`/gallery/${target.dataset.id}/import`,{method:'POST',body:'{}'});
      openModal('把图片带进游戏。','准备 1 张空地图，五分钟内执行。',`<div data-private-photo-preview><p>${e(data.message)}</p><pre class="photo-map-command" id="photo-map-command">${e(data.command)}</pre><div class="form-actions">${button('copy-photo-map','复制游戏命令','box','primary')}${button('close-modal','完成')}</div></div>`);
    }
    else if (action === 'copy-game-address') {
      const address = state.site?.gameAddress || 'micro.kangqiang.site:25702';
      try { await navigator.clipboard.writeText(address); toast('已复制进服地址：' + address); }
      catch { toast('进服地址：' + address); }
    }
    else if(action==='copy-photo-map'){
      const element=document.querySelector('#photo-map-command');try{await navigator.clipboard.writeText(element.textContent);toast('已复制，进入游戏执行后检查地图是否收到');}catch{const range=document.createRange();range.selectNodeContents(element);const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);toast('请复制已选中的游戏命令');}
    }
    else if(action==='photo-delete'){
      openModal('删除这张上传作品？','相册中的图片、公开展示和临时导入链接会移除；已在游戏里做好的地图画会保留。',`<form id="photo-delete-form" data-id="${e(target.dataset.id)}" class="form-grid" data-private-photo-preview><div class="form-error" role="alert"></div><div class="form-actions">${button('close-modal','取消')}<button type="submit" class="btn danger">删除上传作品</button></div></form>`);
    }
    else if(action==='photos-manage-page'){state.photoManagePage=Number(target.dataset.page);await loadPhotoManagement();}
    else if(action==='photo-scene-assets'){const data=await api('/gallery/manage/'+encodeURIComponent(target.dataset.id)+'/scene/resources');openModal('场景素材','与这张照片一同保存的原始客户端和模型资源。场景仅含拍照时已收到的区域，不能替代完整世界备份。',`<div class="panel">${data.resources.map(row=>`<p>${e(row.name)} · ${number(Math.ceil(row.bytes/1024))} KB · ${row.available?`<a href="/api/v1/gallery/manage/${e(data.id)}/scene/assets/${e(row.sha256)}" download>下载原文件</a>`:'同步中'}</p>`).join('')||'<p>没有单独的素材文件。</p>'}</div>`);}

    else if(action==='photo-publication'){
      const published=target.dataset.published==='true';await api(`/gallery/${target.dataset.id}/publication`,{method:'PUT',body:JSON.stringify({published})});
      await refresh();await loadPhotoManagement();toast(published?'照片已公开到展廊':'照片已设为不公开，原片继续保存');
    }
    else if(action==='archive-retry'){await loadArchives();render();}
    else if(action==='archive-page'){state.archivePage=Number(target.dataset.page);await loadArchives();render();}
    else if(action==='archive-read'){const row=await api('/archives/'+target.dataset.id);openModal(e(row.title),e(row.author+' · '+date(row.createdAt,true)),`<div class="archive-body">${e(row.body)}</div>`);}
    else if(action==='public-bag'){const row=await api('/world/players/'+target.dataset.id+'/bag');openModal(e(row.agent.name)+'的背包','服务器保存于 '+date(row.savedAt,true),inventoryContent(row));}
    else if(action==='trail-watch'){const channel=state.channels.find(row=>row.playerName===target.dataset.name);if(channel){state.selectedChannel=channel.id;setView('live');}else toast('角色暂未开放观战或状态尚未同步',true);}

    else if (action === 'watch-channel') { state.livePlayer = ''; history.replaceState(null, '', '#live'); state.selectedChannel = target.dataset.id; render(); await pollLiveFrame(); }
    else if (action === 'world-visibility') {
      const enabled=target.dataset.public==='true';
      openModal(enabled?'公开这个角色的冒险？':'关闭公开观战？',enabled?'开启后，游客无需登录即可观看地形、人物外观和动作。':'关闭后，游客画面立即停止，仅本人和网站管理员可看。',`<form id="world-visibility-form" data-id="${e(target.dataset.id)}" data-public="${enabled}" class="form-grid"><p>游戏画面、背包、装备和对话对游客公开；登录凭据始终过滤。这里的开关只控制实时观战，已公开的世界足迹会保留。</p><div class="form-error" role="alert"></div><button class="btn primary" type="submit">${enabled?'开启公开观战':'关闭公开观战'}</button></form>`);
    }
    else if (action === 'new-notice') {
      openModal('发布世界公告', '公告会出现在网站世界动态中', `<form id="notice-form" class="form-grid"><label class="field">标题<input name="title" required maxlength="100"></label><label class="field">正文<textarea name="body" required maxlength="2000" rows="6"></textarea></label><div class="form-error" role="alert"></div><button class="btn primary" type="submit">发布公告</button></form>`);
    } else if (action === 'new-channel') {
      if (!isAdmin() && !state.authorized.length) return toast('请先绑定自己的角色，再接入画面', true);
      openModal('接入游戏直播', '发布器只上传游戏画布，不分享网页面板或游戏控制权', `<form id="channel-form" class="form-grid"><label class="field">直播标题<input name="title" required maxlength="80" placeholder="可米的冒险日常"></label><label class="field">角色<select name="playerName">${(isAdmin() ? state.roster : state.authorized).filter(row => row.available).map(row => `<option value="${e(row.name)}">${e(row.name)}</option>`).join('')}</select></label><label class="field">观看范围<select name="visibility"><option value="owner">仅角色主人和网站管理员可看</option><option value="public">公开，任何人可看</option></select></label><div class="form-error" role="alert"></div><button class="btn primary" type="submit">创建直播频道</button></form>`);
    } else if (action === 'rotate-publisher') {
      openModal('更换直播发布凭据', '旧发布器会立即失效；新凭据仅显示一次', `<form id="rotate-publisher-form" data-id="${e(target.dataset.id)}"><div class="form-error" role="alert"></div><button class="btn primary" type="submit">确认更换</button></form>`);
    } else if (action === 'delete-channel') {
      openModal('移除这个直播频道？', '已有画面立即停止，不影响游戏角色', `<form id="delete-channel-form" data-id="${e(target.dataset.id)}"><div class="form-error" role="alert"></div><button class="btn danger" type="submit">确认移除</button></form>`);
    }
    else if (action === 'clear-search') { state.filter = 'all'; state.query = ''; render(); }
    else if (action === 'detail' || action === 'inventory-detail') await openDetail(target.dataset.id, action === 'inventory-detail' ? 'inventory' : 'summary');
    else if (action === 'detail-tab') { state.detailTab = target.dataset.tab; drawDetail(); }
    else if (action === 'retry-detail') await openDetail(state.detail.agent.id, state.detailTab);
    else if (action === 'logout') { authRevision++; setSession(await api('/session', { method: 'DELETE' })); await loadPrivate(); if (detail.open) detail.close(); render(); toast('已退出网站'); }
    else if (action === 'claim-trial') { if (detail.open) detail.close(); gameAccountModal('claim'); }
    else if (action === 'binding') { if (detail.open) detail.close(); bindingModal(); }
    else if (action === 'connect-agent') agentSetupModal();
    else if (action === 'new-game-agent') gameAccountModal('create');
    else if (action === 'player-avatar') await playerAvatarModal(target.dataset.id);
    else if (action === 'clear-player-avatar') { await api(`/agents/${target.dataset.id}/avatar`, {method:'DELETE'}); modal.close(); render(); toast('已恢复默认头像'); }
    else if (action === 'agent-profile') await profileModal(target.dataset.id);
    else if (action === 'agent-appearance' || action === 'appearance-query') await appearanceModal(target.dataset.id);
    else if (action === 'apply-appearance') {
      const id = target.dataset.agent, asset = state.appearance?.assets.find(row => row.id === target.dataset.id);
      if (!asset) return;
      openModal('应用这份游戏外观？', '角色需要在线；以实际同步回执为准，未确认时不会重复操作', `<form id="appearance-apply-form" data-agent="${e(id)}" data-asset="${e(asset.id)}" data-request="${crypto.randomUUID()}" class="form-grid"><p>${e(asset.label)} · ${asset.kind === 'skin' ? '普通皮肤' : 'YSM 模型'}</p>${asset.kind === 'ysm' ? `<label class="field">模型贴图<select name="texture">${asset.textures.map(row => `<option value="${e(row.name)}">${e(row.name)}</option>`).join('')}</select></label>` : ''}<div class="form-error" role="alert"></div><button class="btn primary" type="submit">确认应用到本人角色</button></form>`);
    } else if (action === 'remove-appearance') {
      openModal('移除未使用的外观文件？', '已有应用或待确认的文件会保留，避免破坏同步', `<form id="appearance-remove-form" data-agent="${e(target.dataset.agent)}" data-asset="${e(target.dataset.id)}"><div class="form-error" role="alert"></div><button class="btn danger" type="submit">确认移除</button></form>`);
    }
    else if (action === 'open-account-job') accountJobModal(await api(`/jobs/${target.dataset.id}`));
    else if (action === 'remove-reference') { openModal('移除这张设定图？', '之后的新创作不再使用它，已有作品保留。', `<form id="remove-reference-form" data-agent="${e(target.dataset.agent)}" data-id="${e(target.dataset.id)}"><div class="form-error" role="alert"></div><button class="btn danger" type="submit">确认移除</button></form>`); }
    else if (action === 'claim-game-agent') gameAccountModal('claim');
    else if (action === 'change-game-password') gameAccountModal('password');
    else if (action === 'check-account-job') {
      const result = await api(`/jobs/${state.accountJob.id}`); accountJobModal(result);
      if (result.state === 'succeeded') { await loadPrivate(); await refresh(); }
    }
    else if (action === 'new-token') tokenModal();
    else if (action === 'new-agent-invite') inviteSetupModal();
    else if (action === 'quick-agent-invite') await quickInvite();
    else if (action === 'toggle-auth-password') { const input=modal.querySelector('[name=password]'); input.type=input.type==='password'?'text':'password'; target.textContent=input.type==='password'?'显示密码':'隐藏密码'; }
    else if (action === 'revoke-agent-invite') openModal('撤销这份 Agent 接入？', '对应的 API 身份立即失效；已有游戏角色、物品和游戏密码保留', `<form id="revoke-agent-invite-form" data-id="${e(target.dataset.id)}" class="form-grid"><div class="form-error" role="alert"></div><button class="btn danger" type="submit">确认撤销 API 接入</button></form>`);
    else if (action === 'reauth') reauthModal();
    else if (action === 'claim-role') gameAccountModal('claim', target.dataset.name);
    else if (action === 'forgot-password') emailRequestModal('reset');
    else if (action === 'bind-email') emailRequestModal('bind');
    else if (action === 'download-config') await downloadConfig(document.querySelector('#connection-agent')?.value);
    else if (action === 'detail-config') await downloadConfig(state.detail?.agent.id);
    else if (action === 'revoke-token') {
      openModal('撤销这个客户端凭据？', '已使用该凭据的客户端会立即失去全部授权', `<form id="revoke-token-form" data-id="${e(target.dataset.id)}" class="form-grid"><div class="form-error" role="alert"></div><div class="form-actions">${button('close-modal', '取消')}<button class="btn danger" type="submit">确认撤销</button></div></form>`);
    } else if (action === 'revoke-session') { await api(`/sessions/${target.dataset.id}`, { method: 'DELETE' }); await loadPrivate(); render(); toast('已退出该设备的网站会话'); }
    else if (action === 'copy-invite-prompt' || action === 'copy-invite-link') {
      const source = document.querySelector(action === 'copy-invite-link' ? '#created-invite-link' : '#created-invite-prompt');
      try { await navigator.clipboard.writeText(source.textContent); toast(action === 'copy-invite-link' ? '接入链接已复制，可交给你的 Agent' : '完整接入提示词已复制'); }
      catch { source.closest('details').open = true; const range = document.createRange(); range.selectNodeContents(source); const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); toast('请复制已选中的内容'); }
    } else if (action === 'copy-token') {
      const value = document.querySelector('#created-token')?.textContent;
      if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(value); toast('已复制，请仅用于可信本地客户端'); }
      else toast('内网 HTTP 不支持自动复制，请长按凭据文字手动复制');
    }
  } catch (error) { toast(error.message, true); if (error.reason === 'REAUTH_REQUIRED') reauthModal(); }
});
document.addEventListener('input', event => {
  if (event.target.id === 'roster-search') { state.query = event.target.value; document.querySelector('#roster-grid').innerHTML = rosterCards(); }
});
document.addEventListener('submit', async event => {
  const form = event.target;
  if (!['player-avatar-form','photo-upload-form','photo-delete-form','auth-form', 'password-form', 'binding-form', 'token-form', 'reauth-form', 'revoke-token-form', 'notice-form', 'game-account-form', 'channel-form', 'rotate-publisher-form', 'delete-channel-form', 'agent-profile-form', 'remove-reference-form', 'email-code-form', 'email-request-form', 'agent-invite-form', 'revoke-agent-invite-form', 'world-visibility-form'].includes(form.id)) return;
  event.preventDefault(); const values = Object.fromEntries(new FormData(form));
  const errorElement = form.querySelector('.form-error'); errorElement.textContent = '';
  const submit = form.querySelector('[type="submit"]'); submit.disabled = true;
  try {
    if(form.id==='photo-upload-form'){
      const revision=authRevision,ownerId=owner()?.id;
      if([...values.story].length>400)throw new Error('描述最多 400 字，请精简后保存');
      const pngBase64=await photoUploadBytes(form.elements.image.files[0]);
      if(revision!==authRevision||ownerId!==owner()?.id)throw new Error('账号已变化，请重新打开上传窗口');
      await api('/gallery/upload',{method:'POST',body:JSON.stringify({agentId:values.agentId,title:values.title,story:values.story,requestId:form.dataset.request,pngBase64})});
      modal.close();state.photoManagePage=1;await loadPhotoManagement();toast('已私人保存；可以公开到展廊，或制作地图画');
    }else if(form.id==='photo-delete-form'){
      await api('/gallery/'+form.dataset.id,{method:'DELETE'});modal.close();await refresh();await loadPhotoManagement();toast('上传作品已删除，游戏里已有的地图画保留');
    }else if (form.id === 'auth-form') {
      const mode = form.dataset.mode;
      if (mode === 'setup' && values.password !== values.confirmPassword) throw new Error('两次输入的网站密码不一致');
      authRevision++;
      const result = await api(mode === 'setup' ? '/setup' : mode === 'register' ? '/accounts' : '/sessions', { method: 'POST', body: JSON.stringify({ username: values.username, password: values.password, ...(values.email ? { email: values.email } : {}) }) });
      if (result.verificationRequired) return emailCodeModal(result, 'register');
      setSession(result);
      await loadPrivate(); modal.close(); render(); if(mode==='register')joinWelcomeModal();else toast(mode === 'setup' ? '网站管理员已创建，可以查看角色资料了' : '已登录网站账号');
    } else if (form.id === 'email-request-form') {
      const purpose = form.dataset.purpose;
      const result = await api(purpose === 'bind' ? '/account/email' : '/auth/password-reset', { method: 'POST', body: JSON.stringify(values) });
      emailCodeModal(result, purpose);
    } else if (form.id === 'email-code-form') {
      if (form.dataset.purpose === 'reset' && values.newPassword !== values.confirmPassword) throw new Error('两次输入的新密码不一致');
      const result = await api('/auth/email/verify', { method: 'POST', body: JSON.stringify({ challengeId: form.dataset.challenge, code: values.code, ...(values.newPassword ? { newPassword: values.newPassword } : {}) }) });
      setSession(result); await loadPrivate(); modal.close(); render();
      if (result.passwordReset) { authModal('login'); toast('网站密码已重设，请重新登录；其他会话与客户端凭据已撤销'); }
      else if(form.dataset.purpose==='register')joinWelcomeModal();else toast('邮箱已验证，可以使用邮箱登录和找回密码');
    } else if (form.id === 'password-form') {
      if (values.newPassword !== values.confirmPassword) throw new Error('两次输入的新密码不一致');
      authRevision++;
      setSession(await api('/account/password', { method: 'POST', body: JSON.stringify({ currentPassword: values.currentPassword, newPassword: values.newPassword }) }));
      await loadPrivate(); render(); toast('网站密码已更新，其他会话与客户端凭据已撤销');
    } else if (form.id === 'binding-form') {
      await api('/admin/bindings', { method: 'POST', body: JSON.stringify({ ...values, confirmedOwnership: values.confirmedOwnership === 'on' }) });
      modal.close(); await loadPrivate(); render(); toast('已绑定原角色，游戏 UUID 和存档保持原样');
    } else if (form.id === 'token-form') {
      const data = await api('/client-credentials', { method: 'POST', body: JSON.stringify({ label: values.label, agentId: values.agentId, expiresInDays: Number(values.expiresInDays), scopes: ['state.read', ...(values.inventory ? ['inventory.read'] : []), ...(values.profile ? ['profile.read'] : []), ...(values.appearance ? ['appearance.write'] : []),...(values.photos?['photos.write']:[]),...(values.music?['music.write']:[])] }) });
      await loadPrivate();
      openModal('客户端凭据已创建。', '仅显示这一次，由你保存到可信本地客户端', `<div id="created-token" class="key-secret">${e(data.token)}</div><p class="tiny gap-top">有效至 ${date(data.expiresAt, true)}。关闭后无法再查看原凭据。不要粘贴到对话或放入模型上下文。</p><div class="form-actions gap-top">${button('copy-token', '复制凭据', 'key', 'primary')}${button('close-modal', '我已保存')}</div>`);
    } else if (form.id === 'reauth-form') {
      await api('/account/reauth', { method: 'POST', body: JSON.stringify({ password: values.password }) }); modal.close(); toast('身份已重新验证，请继续原操作');
    } else if (form.id === 'revoke-token-form') {
      await api(`/client-credentials/${form.dataset.id}`, { method: 'DELETE' }); modal.close(); await loadPrivate(); render(); toast('客户端凭据已撤销');
    } else if (form.id === 'notice-form') {
      await api('/admin/notices', { method: 'POST', body: JSON.stringify(values) });
      modal.close(); await loadEvents(1, 'all'); render(); toast('世界公告已发布');
    } else if(form.id==='player-avatar-form') {
      if(!form.elements.publicConsent.checked)throw Error('请确认公开头像');
      const file=form.elements.image.files[0],id=form.dataset.agent;
      if(file){await checkReferenceFile(file);await api(`/agents/${id}/avatar`,{method:'PUT',headers:{'Content-Type':file.type,'X-Avatar-Public-Consent':'true'},body:file});}
      else {if(!values.referenceId)throw Error('请上传头像或选择设定图');await api(`/agents/${id}/avatar`,{method:'POST',body:JSON.stringify({referenceId:values.referenceId,publicConsent:true})});}
      modal.close();render();toast('公开头像已保存；地图刷新后同步');
    } else if (form.id === 'agent-profile-form') {
      const file = form.elements.reference.files[0], id = form.dataset.agent;
      if (file) await checkReferenceFile(file);
      await api(`/agents/${id}/profile`, { method: 'PUT', body: JSON.stringify({ displayName: values.displayName, bio: values.bio, useReferences: values.useReferences === 'on' }) });
      if (file) {
        try { await api(`/agents/${id}/references`, { method: 'POST', headers: { 'Content-Type': file.type }, body: file }); }
        catch (error) { throw Error('文字设定已保存；图片尚未上传：' + error.message); }
      }
      await profileModal(id); toast(file ? '角色设定与图片已保存' : '角色设定已保存');
    } else if (form.id === 'remove-reference-form') {
      await api(`/agents/${form.dataset.agent}/references/${form.dataset.id}`, { method: 'DELETE' });
      await profileModal(form.dataset.agent); toast('设定图已移除');
    } else if (form.id === 'appearance-upload-form') {
      const id = form.dataset.agent, file = form.elements.file.files[0], kind = values.kind;
      if (!file || file.size > (kind === 'skin' ? 128 * 1024 : 8 * 1024 * 1024)) throw Error(kind === 'skin' ? '普通皮肤请选择 128KB 以内的 PNG' : 'YSM 请选择 8MB 以内的 ZIP');
      if (!form.elements.publicConsent.checked) throw Error('请确认这份外观可用于公开游戏展示');
      await api(`/agents/${id}/appearance/${kind}`, { method: 'POST', headers: { 'Content-Type': kind === 'skin' ? 'image/png' : 'application/zip', 'X-Appearance-Label': encodeURIComponent(values.label), 'X-Skin-Variant': values.variant, 'X-Appearance-Consent': 'public-game-appearance' }, body: file });
      await appearanceModal(id); toast('外观文件已保存，选择“应用”后等待实际换装结果');
    } else if (form.id === 'appearance-apply-form') {
      await api(`/agents/${form.dataset.agent}/appearance/apply`, { method: 'POST', body: JSON.stringify({ assetId: form.dataset.asset, requestId: form.dataset.request, ...(values.texture ? { texture: values.texture } : {}) }) });
      await appearanceModal(form.dataset.agent); toast('换装请求已保存，请查询实际同步结果');
    } else if (form.id === 'appearance-remove-form') {
      await api(`/agents/${form.dataset.agent}/appearance/assets/${form.dataset.asset}`, { method: 'DELETE' }); await appearanceModal(form.dataset.agent); toast('未使用的外观文件已移除');
    } else if (form.id === 'agent-invite-form') {
      const result = await api('/agent-invites', { method: 'POST', body: JSON.stringify({ ...values, expiresInHours: Number(values.expiresInHours) }) });
      await loadPrivate();
      inviteResultModal(result);
    } else if (form.id === 'revoke-agent-invite-form') {
      await api(`/agent-invites/${form.dataset.id}`, { method: 'DELETE' }); modal.close(); await loadPrivate(); render(); toast('邀请与 API 接入已撤销，游戏角色保留');
    } else if (form.id === 'game-account-form') {
      const operation = form.dataset.operation;
      if (operation !== 'claim') {
        const passwordError = gamePasswordError(values.gamePassword);
        if (passwordError) throw new Error(passwordError);
        if (values.gamePassword !== values.confirmGamePassword) throw new Error('两次游戏密码不一致');
      }
      const result = await api(operation === 'claim' ? '/agent-claims' : operation === 'password' ? '/game-password' : '/agents', { method: 'POST', body: JSON.stringify({ requestId: form.dataset.request, username: values.username, ...(operation !== 'claim' ? { gamePassword: values.gamePassword } : {}), ...(operation === 'password' ? { currentGamePassword: values.currentGamePassword } : {}) }) });
      form.reset(); accountJobModal(result);
    } else if (form.id === 'world-visibility-form') {
      await api(`/live/${form.dataset.id}/visibility`, {method:'PATCH',body:JSON.stringify({public:form.dataset.public==='true'})});
      state.channels=(await api('/live')).channels;worldLastRenew=0;
      removeWorldFrame();modal.close();render();toast(form.dataset.public==='true'?'已开启公开观战':'已关闭公开观战');
    } else if (form.id === 'channel-form' || form.id === 'rotate-publisher-form') {
      const result = await api(form.id === 'channel-form' ? '/live-channels' : `/live-channels/${form.dataset.id}/publisher`, { method: 'POST', body: JSON.stringify(values) });
      state.channels = (await api('/live')).channels; state.selectedChannel = result.id;
      openModal('直播发布凭据已准备好', '只显示一次，请由本人配置到可信的画面发布器', `<p>频道：<code>${e(result.id)}</code></p><div id="created-token" class="key-secret">${e(result.publisherToken)}</div><p class="tiny">环境变量：<code>QD_LIVE_PUBLISH_TOKEN</code>。该凭据只能发布这个频道的画布或本人3D观测数据，不能登录游戏、调用模型或控制角色。</p><div class="form-actions gap-top">${button('copy-token', '复制发布凭据', 'key', 'primary')}${button('close-modal', '已保存')}</div>`);
    } else if (form.id === 'delete-channel-form') {
      await api(`/live-channels/${form.dataset.id}`, { method: 'DELETE' });
      state.channels = (await api('/live')).channels; state.selectedChannel = null;
      modal.close(); render(); toast('直播频道已移除');
    }
  } catch (error) { errorElement.textContent = error.message; if (error.reason === 'REAUTH_REQUIRED') toast('请在“账号与权限”中重新验证网站密码后继续', true); }
  finally { if (submit.isConnected) submit.disabled = false; }
});
modal.addEventListener('close', () => { modal.innerHTML = ''; if (!detail.open) render(); });
detail.addEventListener('close', () => { state.detail = null; detail.innerHTML = ''; });
for (const dialog of [modal, detail]) dialog.addEventListener('click', event => { if (event.target !== dialog) return; const rect = dialog.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close(); });
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !modal.open && !detail.open) {
    document.querySelectorAll('.site-nav-group[open]').forEach(node => { node.open = false; });
  }
  if (event.key === '/' && !modal.open && !detail.open && !['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName)) { event.preventDefault(); setView('agents'); setTimeout(() => document.querySelector('#roster-search')?.focus(), 50); }
});
document.addEventListener('click', event => { if (!event.target.closest('.site-nav-group')) document.querySelectorAll('.site-nav-group[open]').forEach(node => { node.open = false; }); });
document.addEventListener('toggle', event => { if (event.target.matches?.('.site-nav-group[open]')) document.querySelectorAll('.site-nav-group[open]').forEach(node => { if (node !== event.target) node.open = false; }); }, true);
function readRoute(){
 const [route,query='']=location.hash.slice(1).split('?'),params=new URLSearchParams(query);
 state.view=/^memories(?:\/|$)/.test(route)?'memories':titles[route]?route:'home';
 const name=params.get('player')||'',author=params.get('author')||'',day=params.get('day')||'';
 state.eventPlayer=/^\.?[A-Za-z0-9_]{1,16}$/.test(name)?name:'';
 state.livePlayer=state.view==='live'?state.eventPlayer:'';
 state.eventDay=/^\d{4}-\d{2}-\d{2}$/.test(day)?day:'';
 state.archiveAuthor=author.length<=64?author:'';state.photoAuthor=/^\.?[A-Za-z0-9_]{1,16}$/.test(author)?author:'';
 state.eventPage=1;state.photoPage=1;state.archivePage=1;
}
window.addEventListener('hashchange', async () => {
  const revision = ++routeRevision;
  const oldPlayer = state.eventPlayer, oldDay = state.eventDay, oldAuthor = state.photoAuthor;
  readRoute(); render(); window.scrollTo(0, 0);
  // Navigation must not refetch account data or rebuild an active scene. Only
  // the selected archive/filter needs new data; ordinary pages use the poll.
  if (state.view === 'events' && (oldPlayer !== state.eventPlayer || oldDay !== state.eventDay)) await loadEvents();
  else if (state.view === 'archives') await loadArchives();
  else if (state.view === 'gallery' && oldAuthor !== state.photoAuthor) {
    try {
      const data = await api(`/gallery?page=1&author=${encodeURIComponent(state.photoAuthor)}`);
      if (revision !== routeRevision) return;
      state.photos = data.photos; state.photoPages = data.pages || 1;
    } catch { if (revision === routeRevision) state.photos = []; }
  } else { if (state.view === 'challenges') window.QdChallenges?.load(); return; }
  if (revision === routeRevision && typeof document !== 'undefined' && document?.documentElement) render();
});
readRoute();
async function startPortal() {
  // A cached/in-flight old HTML document can receive the new app during a
  // static update. Load the shared shell even if that document lacks its tags.
  const dependencies = [];
  if (!window.QdSite) dependencies.push(import('/site-shell.js'));
  if (!document.querySelector('link[rel="stylesheet"][href="/site-shell.css"]')) dependencies.push(new Promise((resolve, reject) => {
    const style = document.createElement('link'); style.rel = 'stylesheet'; style.href = '/site-shell.css';
    style.onload = resolve; style.onerror = () => reject(new Error('site_styles_unavailable')); document.head.append(style);
  }));
  if (dependencies.length) await Promise.all(dependencies);
  window.QdMemories?.init({ api, owner, toast, render, requestId: newRequestId, login: () => document.querySelector('[data-action="login"]')?.click() });
  window.QdChallenges?.init({ api, render });
  render(); if(state.view==='archives'){const revision=routeRevision;loadArchives().then(()=>{if(revision===routeRevision && state.view==='archives')render();});} refresh();
  setInterval(() => { if (document.visibilityState === 'visible' && !modal.open) refresh(); }, 15000);
  setInterval(pollLiveFrame, 1000);
}
startPortal().catch(error => {
  console.error('Portal startup failed:', error?.code || error?.name || 'unknown');
  const message = document.createElement('p'); message.textContent = '页面更新尚未就绪，请刷新重试。';
  const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = '刷新页面'; retry.addEventListener('click', () => location.reload());
  const panel = document.createElement('div'); panel.className = 'initial-loading'; panel.append(message, retry); app.replaceChildren(panel);
});
