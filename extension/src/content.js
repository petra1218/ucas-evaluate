/**
 * 内容脚本入口：串起 解析 → 面板 → AI 生成 → 填写。
 *
 * 两条硬规矩：
 *   1. 只在「已经进入评估表单」的页面出现面板，列表页、其它页面一律不显示。
 *   2. 只填写，不提交。验证码只聚焦，提交按钮由用户自己按。
 */
(function () {
  'use strict';

  const NS = (window.__ucasEval = window.__ucasEval || {});
  const parse = NS.parse;
  const fill = NS.fill;
  const panel = NS.panel;
  const policyLib = NS.policy;

  let currentScan = null;
  let currentPolicy = policyLib ? policyLib.DEFAULT_POLICY : null;
  let mounted = false;

  function sendMessage(msg) {
    return new Promise(function (resolve) {
      try {
        chrome.runtime.sendMessage(msg, function (res) {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
            return;
          }
          resolve(res || { ok: false, error: '后台无响应' });
        });
      } catch (e) {
        resolve({ ok: false, error: String(e && e.message ? e.message : e) });
      }
    });
  }

  function rescan() {
    currentScan = parse.scanForm();
    if (panel && mounted) panel.renderScan(currentScan);
    return currentScan;
  }

  async function onGenerate(input) {
    const scan = rescan();
    if (!scan.textareas.length) {
      panel.setStatus('这一页没有主观题，无需生成评语。', 'err');
      return;
    }
    const token = String((input && input.token) || '').trim();
    if (!token) {
      panel.setStatus('还没填访问凭证，在「详情」里填一下再生成。', 'err');
      return;
    }
    panel.setBusy(true);
    panel.setStatus('正在请求 AI 生成评语…', 'busy');
    try {
      const questions = scan.textareas.map(function (t) {
        return { id: t.index + 1, label: t.label || '第 ' + (t.index + 1) + ' 题' };
      });
      const res = await sendMessage({
        type: 'AI_GENERATE',
        token: token,
        persistToken: !!(input && input.rememberToken),
        payload: {
          course: input.course,
          attitude: input.attitude,
          extra: input.extra,
          questions: questions
        }
      });
      if (!res || !res.ok) {
        panel.setStatus('生成失败：' + ((res && res.error) || '未知错误'), 'err');
        return;
      }
      const answers = {};
      (res.answers || []).forEach(function (a) {
        const text = String(a.text || '').trim();
        if (text) answers['t' + a.id] = text;
      });
      const count = Object.keys(answers).length;
      if (!count) {
        panel.setStatus('AI 没有返回可用评语，换个态度或补充说明再试。', 'err');
        return;
      }
      panel.setAnswers(answers);
      const missing = (res.missing || []).length;
      panel.setStatus(
        '已生成 ' + count + ' 条评语' + (missing ? '，有 ' + missing + ' 条没生成，请手动补' : '') + '。请过目后点「一键填写」。',
        missing ? 'err' : 'ok'
      );
    } finally {
      panel.setBusy(false);
    }
  }

  async function onFill(input) {
    const scan = rescan();
    const cfgRes = await sendMessage({ type: 'GET_CONFIG' });
    const cfg = (cfgRes && cfgRes.config) || {};

    const answers = input.answers || {};
    const hasText = Object.keys(answers).length > 0;
    const choices = panel.getChoices ? panel.getChoices() : {};
    const attitude = (input && input.attitude) || (panel.currentAttitude && panel.currentAttitude()) || 'both_like';

    // 态度 → 每道评分题选哪一档（规则可由云函数下发）
    const ratingLevels = policyLib ? policyLib.planFor(scan, currentPolicy, attitude) : null;

    // 页面给主观题设了最小/最大长度，先在本地查一遍，省得提交时才报错
    const lengthIssues = [];
    scan.textareas.forEach(function (t) {
      const text = answers[t.id];
      if (!text) return;
      const len = Array.from(text).length;
      if (t.minLength && len < t.minLength) {
        lengthIssues.push('「' + (t.label || t.id) + '」只有 ' + len + ' 字，页面要求至少 ' + t.minLength + ' 字');
      }
      if (t.maxLength && len > t.maxLength) {
        lengthIssues.push('「' + (t.label || t.id) + '」有 ' + len + ' 字，超过上限 ' + t.maxLength + ' 字');
      }
    });

    panel.setBusy(true);
    try {
      const result = fill.apply(scan, {
        ratingLevels: ratingLevels,
        ratingStrategy: cfg.ratingStrategy || 'highest',
        choiceStrategy: cfg.choiceStrategy || 'none',
        choices: choices,
        answers: answers,
        fillRating: cfg.fillRating !== false,
        fillChoice: cfg.fillChoice !== false,
        fillText: true
      });
      fill.focusCaptcha(scan);

      const parts = [];
      const levelText = describeLevels(result.ratingByLevel);
      parts.push('评分题 ' + result.ratingDone + '/' + scan.ratingGroups.length + (levelText ? '（' + levelText + '）' : ''));
      if (scan.choiceGroups.length) {
        parts.push('选择题 ' + result.choiceDone + ' 项');
      }
      parts.push('主观题 ' + result.textDone + '/' + scan.textareas.length);

      let msg = '已填写：' + parts.join('，') + '。';
      if (!hasText && scan.textareas.length) {
        msg += '主观题未填（还没生成评语）。';
      }
      const unansweredChoice = scan.choiceGroups.filter(function (g) {
        return !choices[g.name] || !choices[g.name].length;
      });
      if (unansweredChoice.length) {
        msg += '有 ' + unansweredChoice.length + ' 道选择题你没勾，没填。';
      }
      if (lengthIssues.length) {
        msg += ' 注意：' + lengthIssues.join('；') + '。';
      }
      if (scan.captcha) {
        msg += '光标已移到验证码框，请自行输入并提交。';
      } else {
        msg += '请自行检查后提交。';
      }
      if (result.failed.length) {
        msg += ' 有 ' + result.failed.length + ' 项填写失败。';
      }
      const bad = result.failed.length > 0 || lengthIssues.length > 0;
      panel.setStatus(msg, bad ? 'err' : 'ok');
    } finally {
      panel.setBusy(false);
    }
  }

  /** 把「各档填了几道」写成一句人话 */
  function describeLevels(byLevel) {
    if (!byLevel || !policyLib) return '';
    const names = policyLib.LEVEL_NAMES;
    const order = policyLib.LEVELS;
    const parts = [];
    order.forEach(function (lv) {
      if (byLevel[lv]) parts.push(names[lv] + ' ' + byLevel[lv]);
    });
    if (byLevel.fallback) parts.push('兜底策略 ' + byLevel.fallback);
    return parts.join(' · ');
  }

  function onUndo() {
    const r = fill.undo();
    panel.setStatus(r.ok ? '已撤销上一次填写。' : r.reason, r.ok ? 'ok' : 'err');
  }

  async function onExport() {
    const scan = rescan();
    const data = parse.exportDebug(scan);
    const text = JSON.stringify(data, null, 2);
    // eslint-disable-next-line no-console
    console.log('[UCAS 评估助手] 解析结果\n' + text);

    let copied = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch (e) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch (e2) {
        copied = false;
      }
    }
    panel.setStatus(
      copied
        ? '解析结果已复制到剪贴板，同时输出在控制台。'
        : '解析结果已输出到控制台（F12 查看）。',
      'ok'
    );
  }

  function onOpenOptions() {
    sendMessage({ type: 'OPEN_OPTIONS' });
  }

  /** 拉云端策略：改评分规则 / 态度文案不用重发插件 */
  async function loadPolicy() {
    const res = await sendMessage({ type: 'GET_POLICY' });
    if (res && res.ok && res.policy && policyLib) {
      currentPolicy = policyLib.normalize(res.policy);
      panel.setPolicy(currentPolicy);
      if (res.source === 'cloud') {
        panel.setStatus('已同步云端评分策略（' + (currentPolicy.version || '未标版本') + '）。', '');
      }
    }
  }

  async function checkUpdate(force) {
    const res = await sendMessage({ type: 'CHECK_UPDATE', force: !!force });
    if (!res || !res.ok) {
      if (force) panel.setStatus('检查更新失败：' + ((res && res.error) || '未知错误'), 'err');
      return;
    }
    panel.setUpdate(res.info);
    if (force) {
      panel.setStatus(
        res.info && res.info.hasUpdate
          ? '有新版 v' + res.info.latest + '，点右上角下载。'
          : '已经是最新版（v' + res.info.current + '）。',
        res.info && res.info.hasUpdate ? '' : 'ok'
      );
    }
  }

  /** 把后台已存的凭证回填到面板 */
  async function syncConfig() {
    const res = await sendMessage({ type: 'GET_CONFIG' });
    if (!res || !res.ok || !res.config) return;
    // 后台返回慢时别覆盖用户已经手填的凭证
    const typed = panel.readToken ? panel.readToken() : '';
    if (!typed && panel.setToken) {
      panel.setToken(res.config.token || '', !!res.config.rememberToken);
    }
  }

  function init() {
    if (document.getElementById('ucas-eval-panel-host')) return;

    const scan = parse.scanForm();
    currentScan = scan;

    // 没进入评估表单（课程列表、其它页面）就不显示面板
    if (!parse.hasQuestions(scan)) {
      registerListener(false);
      return;
    }

    panel.mount({
      onGenerate: onGenerate,
      onFill: onFill,
      onUndo: onUndo,
      onExport: onExport,
      onOpenOptions: onOpenOptions,
      onCheckUpdate: function () {
        checkUpdate(true);
      }
    });
    mounted = true;
    panel.renderScan(scan);
    panel.setStatus('已识别页面。选好态度后生成评语，或直接一键填写。', '');

    syncConfig();
    loadPolicy();
    checkUpdate(false);

    registerListener(true);
  }

  function registerListener(active) {
    if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.onMessage) return;
    chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
      if (!msg || !msg.type) return false;

      if (msg.type === 'PING') {
        if (!active) {
          sendResponse({ ok: false, reason: 'not-eval-form', url: location.href });
          return false;
        }
        sendResponse({
          ok: true,
          url: location.href,
          pageType: parse.detectPageType(),
          counts: currentScan
            ? {
                rating: currentScan.ratingGroups.length,
                choice: currentScan.choiceGroups.length,
                textarea: currentScan.textareas.length
              }
            : null
        });
        return false;
      }

      if (!active) {
        sendResponse({ ok: false, error: '当前页面不是评估表单' });
        return false;
      }

      if (msg.type === 'RESCAN') {
        const s = rescan();
        sendResponse({
          ok: true,
          counts: {
            rating: s.ratingGroups.length,
            choice: s.choiceGroups.length,
            textarea: s.textareas.length
          }
        });
        return false;
      }

      if (msg.type === 'FILL_NOW') {
        onFill({ course: {}, answers: panel.getAnswers() }).then(function () {
          sendResponse({ ok: true });
        });
        return true;
      }

      return false;
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
