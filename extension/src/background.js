/**
 * 后台 Service Worker：代理 AI 请求 + 读写配置。
 *
 * 为什么放在后台：内容脚本的 fetch 会受页面 CSP 限制，
 * 放到 Service Worker 里更稳，也不必为云函数地址申请宽泛的 host 权限。
 */

const DEFAULT_CONFIG = {
  endpoint: '',
  token: '',
  ratingStrategy: 'highest', // highest | second | middle | lowest
  choiceStrategy: 'none', // first | none —— 默认不替你勾选择题
  fillRating: true,
  fillChoice: true
};

function getConfig() {
  return new Promise((resolve) => {
    chrome.storage.local.get(DEFAULT_CONFIG, (items) => {
      resolve(Object.assign({}, DEFAULT_CONFIG, items || {}));
    });
  });
}

async function callAi(payload) {
  const cfg = await getConfig();
  const endpoint = String(cfg.endpoint || '').trim();
  const token = String(cfg.token || '').trim();

  if (!endpoint) {
    return { ok: false, error: '还没配置云函数地址，请先到设置页填写。' };
  }
  if (!/^https?:\/\//i.test(endpoint)) {
    return { ok: false, error: '云函数地址必须以 http:// 或 https:// 开头。' };
  }
  if (!token) {
    return { ok: false, error: '还没配置访问凭证，请先到设置页填写。' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 65000);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-eval-token': token
      },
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
    callAi(msg.payload || {})
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, error: String(e && e.message ? e.message : e) }));
    return true;
  }

  if (msg.type === 'GET_CONFIG') {
    getConfig().then((config) => sendResponse({ ok: true, config }));
    return true;
  }

  if (msg.type === 'OPEN_OPTIONS') {
    chrome.runtime.openOptionsPage();
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
