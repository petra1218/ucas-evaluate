/**
 * 后台 Service Worker：代理 AI 请求、拉云端策略、检查更新、读写配置。
 *
 * 为什么放在后台：内容脚本的 fetch 会受页面 CSP 限制，
 * 放到 Service Worker 里更稳，也不必为云函数地址申请宽泛的 host 权限。
 *
 * 关于请求头：云函数网关会吞掉 OPTIONS 预检（返回 200 但不带 CORS 头），
 * 所以这里必须发「简单请求」——content-type 用 text/plain、不带任何自定义头，
 * 凭证放进 body。这样浏览器不会预检，函数照样能 JSON.parse 出参数。
 */

const BUILTIN_ENDPOINT = 'https://env-00jy5xnvxwkv.dev-hz.cloudbasefunction.cn/ucas-eval-ai';

const REPO_OWNER = 'petra1218';
const REPO_NAME = 'ucas-evaluate';

const POLICY_TTL_MS = 6 * 60 * 60 * 1000;
const UPDATE_TTL_MS = 12 * 60 * 60 * 1000;
const UPDATE_ALARM = 'ucas-eval-check-update';

const DEFAULT_CONFIG = {
  endpoint: BUILTIN_ENDPOINT,
  token: '',
  rememberToken: false,
  ratingStrategy: 'highest', // 云端策略不可用时的兜底
  choiceStrategy: 'best', // best | none —— 默认连选择题一起勾
  fillRating: true,
  fillChoice: true
};

function storageGet(area, keys) {
  return new Promise((resolve) => {
    try {
      if (!area) return resolve({});
      area.get(keys, (items) => resolve(items || {}));
    } catch (e) {
      resolve({});
    }
  });
}

function storageSet(area, items) {
  return new Promise((resolve) => {
    try {
      if (!area) return resolve(false);
      area.set(items, () => resolve(!chrome.runtime.lastError));
    } catch (e) {
      resolve(false);
    }
  });
}

function storageRemove(area, keys) {
  return new Promise((resolve) => {
    try {
      if (!area) return resolve(false);
      area.remove(keys, () => resolve(!chrome.runtime.lastError));
    } catch (e) {
      resolve(false);
    }
  });
}

/**
 * 读配置。凭证优先取会话级（不落盘），其次取本地（用户勾了「记住」）。
 */
async function getConfig() {
  const local = await storageGet(chrome.storage.local, DEFAULT_CONFIG);
  const cfg = Object.assign({}, DEFAULT_CONFIG, local);
  const session = await storageGet(chrome.storage.session, ['token']);
  if (session && session.token) cfg.token = session.token;
  if (!cfg.endpoint) cfg.endpoint = BUILTIN_ENDPOINT;

  // 一次性迁移：v1.3.0 及更早默认「不勾选择题」，v1.3.1 起一键填写要连选择题一起勾。
  // 老用户本地存的 'none' / 'first' 是旧默认，不是显式选择，这里升级一次；
  // 迁移后用户在设置页里再选「不填」就会被保留。
  if (!local.choiceStrategyMigrated) {
    if (cfg.choiceStrategy === 'none' || cfg.choiceStrategy === 'first') {
      cfg.choiceStrategy = 'best';
    }
    storageSet(chrome.storage.local, {
      choiceStrategy: cfg.choiceStrategy,
      choiceStrategyMigrated: true
    });
  }

  return cfg;
}

/** 保存凭证：会话级必存；只有勾了记住才写本地 */
async function saveToken(token, remember) {
  const t = String(token || '').trim();
  await storageSet(chrome.storage.session, { token: t });
  if (remember) await storageSet(chrome.storage.local, { token: t, rememberToken: true });
  else await storageRemove(chrome.storage.local, ['token']);
  if (!remember) await storageSet(chrome.storage.local, { rememberToken: false });
  return t;
}

/** 统一发「简单请求」，绕开被网关吞掉的预检 */
async function postJson(endpoint, payload, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || 65000);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch (e) {
      return { ok: false, status: res.status, error: '返回的不是 JSON（HTTP ' + res.status + '）：' + text.slice(0, 200) };
    }
    return { ok: res.ok && !!data && data.ok === true, status: res.status, data };
  } catch (e) {
    const reason = e && e.name === 'AbortError' ? '请求超时' : (e && e.message) || String(e);
    return { ok: false, error: '请求失败：' + reason };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 调云函数生成评语。token 由调用方传入（面板里现填的），为空时回落到已存配置。
 */
async function callAi(payload, tokenOverride, endpointOverride) {
  const cfg = await getConfig();
  const endpoint = String(endpointOverride || cfg.endpoint || BUILTIN_ENDPOINT).trim();
  const token = String(tokenOverride || cfg.token || '').trim();

  if (!endpoint) {
    return { ok: false, error: '还没配置云函数地址，请先到设置页填写。' };
  }
  if (!/^https?:\/\//i.test(endpoint)) {
    return { ok: false, error: '云函数地址必须以 http:// 或 https:// 开头。' };
  }
  if (!token) {
    return { ok: false, error: '还没填访问凭证，在面板「详情」里填一下。' };
  }

  const r = await postJson(endpoint, Object.assign({ token }, payload), 65000);
  if (!r.ok) {
    return { ok: false, error: (r.data && r.data.error) || r.error || '云函数返回 HTTP ' + r.status };
  }
  const data = r.data;
  return { ok: true, answers: data.answers || [], missing: data.missing || [], model: data.model };
}

/**
 * 拉云端评分策略（态度档位、题目分类关键词、反向题关键词）。
 * 云函数没配、没上传新版、或者网络不通，都没关系：拿不到就用缓存或插件内置默认值。
 */
async function fetchPolicy(force) {
  const cached = await storageGet(chrome.storage.local, ['policy', 'policyAt']);
  const fresh = cached.policy && Date.now() - (cached.policyAt || 0) < POLICY_TTL_MS;
  if (!force && fresh) {
    return { ok: true, policy: cached.policy, source: 'cache' };
  }

  const cfg = await getConfig();
  const endpoint = String(cfg.endpoint || BUILTIN_ENDPOINT).trim();
  if (!/^https?:\/\//i.test(endpoint)) {
    return { ok: false, error: '云函数地址不合法', policy: cached.policy || null, source: 'builtin' };
  }

  const r = await postJson(endpoint, { action: 'policy', token: cfg.token || '' }, 20000);
  if (r.ok && r.data && r.data.policy) {
    await storageSet(chrome.storage.local, { policy: r.data.policy, policyAt: Date.now() });
    return { ok: true, policy: r.data.policy, source: 'cloud' };
  }
  // 云端还没上传带 policy 的版本：退回缓存，没有缓存就让内容脚本用内置默认
  return {
    ok: false,
    error: (r.data && r.data.error) || r.error || '云端未返回策略',
    policy: cached.policy || null,
    source: cached.policy ? 'cache' : 'builtin'
  };
}

// ---------- 检查更新（A 方案：插件自己查 Release，不依赖浏览器更新通道） ----------

function parseVersion(v) {
  return String(v || '')
    .replace(/^v/i, '')
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
}

function compareVersion(a, b) {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  for (let i = 0; i < Math.max(va.length, vb.length); i++) {
    const d = (va[i] || 0) - (vb[i] || 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}

async function fetchJson(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || 15000);
  try {
    const res = await fetch(url, { signal: controller.signal, headers: { accept: 'application/json' } });
    if (!res.ok) return null;
    return await res.json();
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function pickRelease(best, tag, url, notes) {
  if (!tag) return best;
  const version = String(tag).replace(/^v/i, '');
  if (best && compareVersion(best.version, version) >= 0) return best;
  return { version, url, notes: String(notes || '').slice(0, 500) };
}

async function checkUpdate(force) {
  const current = chrome.runtime.getManifest().version;
  const cached = await storageGet(chrome.storage.local, ['updateInfo', 'updateAt']);
  if (!force && cached.updateInfo && Date.now() - (cached.updateAt || 0) < UPDATE_TTL_MS) {
    return { ok: true, info: cached.updateInfo, source: 'cache' };
  }

  let best = null;

  const gh = await fetchJson(`https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`);
  if (gh) {
    best = pickRelease(best, gh.tag_name, gh.html_url, gh.body);
  }

  const gc = await fetchJson(`https://api.gitcode.com/api/v5/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`);
  if (gc) {
    const item = Array.isArray(gc) ? gc[0] : gc;
    if (item) {
      const tag = item.tag_name || item.tag || '';
      const url =
        item.html_url || `https://gitcode.com/${REPO_OWNER}/${REPO_NAME}/releases/${encodeURIComponent(tag)}`;
      best = pickRelease(best, tag, url, item.body || item.description);
    }
  }

  const info = {
    checkedAt: Date.now(),
    current,
    latest: best ? best.version : null,
    hasUpdate: !!(best && compareVersion(best.version, current) > 0),
    url: best ? best.url : null,
    notes: best ? best.notes : ''
  };

  await storageSet(chrome.storage.local, { updateInfo: info, updateAt: Date.now() });
  return { ok: true, info, source: 'live' };
}

function setupAlarms() {
  try {
    chrome.alarms.create(UPDATE_ALARM, { periodInMinutes: 720 });
  } catch (e) {
    /* 没有 alarms 权限就跳过，不影响手动检查 */
  }
}

if (chrome.alarms && chrome.alarms.onAlarm) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm && alarm.name === UPDATE_ALARM) checkUpdate(true);
  });
}

chrome.runtime.onInstalled.addListener(() => {
  setupAlarms();
  checkUpdate(true);
});

chrome.runtime.onStartup.addListener(() => {
  setupAlarms();
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  if (msg.type === 'AI_GENERATE') {
    const token = String(msg.token || '');
    const persist = !!msg.persistToken;
    (token ? saveToken(token, persist) : Promise.resolve(''))
      .then((t) => callAi(msg.payload || {}, t || token))
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, error: String(e && e.message ? e.message : e) }));
    return true;
  }

  if (msg.type === 'TEST_AI') {
    callAi(
      {
        course: { name: '连接测试', teacher: '测试' },
        attitude: 'both_like',
        questions: [{ id: 1, label: '你认为本课程的教学内容如何？' }]
      },
      String(msg.token || ''),
      msg.endpoint ? String(msg.endpoint) : ''
    )
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, error: String(e && e.message ? e.message : e) }));
    return true;
  }

  if (msg.type === 'GET_CONFIG') {
    getConfig().then((config) => sendResponse({ ok: true, config, builtinEndpoint: BUILTIN_ENDPOINT }));
    return true;
  }

  if (msg.type === 'SAVE_CONFIG') {
    const cfg = msg.config || {};
    const token = String(cfg.token || '').trim();
    const remember = !!cfg.rememberToken;
    const localItems = {
      endpoint: String(cfg.endpoint || BUILTIN_ENDPOINT).trim() || BUILTIN_ENDPOINT,
      ratingStrategy: cfg.ratingStrategy || 'highest',
      choiceStrategy: cfg.choiceStrategy === 'none' ? 'none' : 'best',
      choiceStrategyMigrated: true,
      fillRating: cfg.fillRating !== false,
      fillChoice: cfg.fillChoice !== false,
      rememberToken: remember
    };
    Promise.all([storageSet(chrome.storage.local, localItems), saveToken(token, remember)])
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e && e.message ? e.message : e) }));
    return true;
  }

  if (msg.type === 'GET_POLICY') {
    fetchPolicy(!!msg.force)
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, error: String(e && e.message ? e.message : e) }));
    return true;
  }

  if (msg.type === 'CHECK_UPDATE') {
    checkUpdate(!!msg.force)
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, error: String(e && e.message ? e.message : e) }));
    return true;
  }

  if (msg.type === 'OPEN_URL') {
    const url = String(msg.url || '');
    if (/^https?:\/\//i.test(url)) chrome.tabs.create({ url });
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'OPEN_OPTIONS') {
    chrome.runtime.openOptionsPage();
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
