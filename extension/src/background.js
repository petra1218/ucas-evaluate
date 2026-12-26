/**
 * 后台 Service Worker：代理 AI 请求 + 读写配置。
 *
 * 为什么放在后台：内容脚本的 fetch 会受页面 CSP 限制，
 * 放到 Service Worker 里更稳，也不必为云函数地址申请宽泛的 host 权限。
 *
 * 关于请求头：云函数网关会吞掉 OPTIONS 预检（返回 200 但不带 CORS 头），
 * 所以这里必须发「简单请求」——content-type 用 text/plain、不带任何自定义头，
 * 凭证放进 body。这样浏览器不会预检，函数照样能 JSON.parse 出参数。
 */

const BUILTIN_ENDPOINT = 'https://env-00jy5xnvxwkv.dev-hz.cloudbasefunction.cn/ucas-eval-ai';

const DEFAULT_CONFIG = {
  endpoint: BUILTIN_ENDPOINT,
  token: '',
  rememberToken: false,
  ratingStrategy: 'highest', // highest | second | middle | lowest
  choiceStrategy: 'none', // first | none —— 默认不替你勾选择题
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

/**
 * 调云函数。token 由调用方传入（面板里现填的），为空时回落到已存配置。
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
    return { ok: false, error: '还没填访问凭证，在面板「AI 评语服务」里填一下。' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 65000);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      // 简单请求：不带自定义头，避免触发 OPTIONS 预检（网关会吞掉预检）
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify(Object.assign({ token }, payload)),
      signal: controller.signal
    });
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch (e) {
      return {
        ok: false,
        error: '云函数返回的不是 JSON（HTTP ' + res.status + '）：' + text.slice(0, 200)
      };
    }
    if (!res.ok || !data || data.ok !== true) {
      return {
        ok: false,
        error: (data && data.error) || '云函数返回 HTTP ' + res.status
      };
    }
    return { ok: true, answers: data.answers || [], missing: data.missing || [], model: data.model };
  } catch (e) {
    const reason = e && e.name === 'AbortError' ? '请求超时' : (e && e.message) || String(e);
    return { ok: false, error: '调用云函数失败：' + reason };
  } finally {
    clearTimeout(timer);
  }
}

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
      choiceStrategy: cfg.choiceStrategy || 'none',
      fillRating: cfg.fillRating !== false,
      fillChoice: cfg.fillChoice !== false,
      rememberToken: remember
    };
    Promise.all([storageSet(chrome.storage.local, localItems), saveToken(token, remember)])
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e && e.message ? e.message : e) }));
    return true;
  }

  if (msg.type === 'OPEN_OPTIONS') {
    chrome.runtime.openOptionsPage();
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
