(function () {
  'use strict';

  var DEFAULT_CONFIG = {
    endpoint: '',
    token: '',
    rememberToken: false,
    ratingStrategy: 'highest',
    choiceStrategy: 'best',
    fillRating: true,
    fillChoice: true
  };

  var els = {
    endpoint: document.getElementById('endpoint'),
    token: document.getElementById('token'),
    rememberToken: document.getElementById('rememberToken'),
    ratingStrategy: document.getElementById('ratingStrategy'),
    choiceStrategy: document.getElementById('choiceStrategy'),
    fillRating: document.getElementById('fillRating'),
    fillChoice: document.getElementById('fillChoice'),
    btnSave: document.getElementById('btnSave'),
    btnTest: document.getElementById('btnTest'),
    msg: document.getElementById('msg'),
    testMsg: document.getElementById('testMsg'),
    version: document.getElementById('version'),
    btnCheckUpdate: document.getElementById('btnCheckUpdate'),
    updateMsg: document.getElementById('updateMsg')
  };

  function setMsg(el, text, kind) {
    el.textContent = text || '';
    el.className = kind || '';
  }

  function send(msg) {
    return new Promise(function (resolve) {
      chrome.runtime.sendMessage(msg, function (res) {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(res || { ok: false, error: '后台无响应' });
      });
    });
  }

  function load() {
    send({ type: 'GET_CONFIG' }).then(function (res) {
      var cfg = Object.assign({}, DEFAULT_CONFIG, (res && res.config) || {});
      els.endpoint.value = cfg.endpoint || (res && res.builtinEndpoint) || '';
      els.token.value = cfg.token || '';
      els.rememberToken.checked = !!cfg.rememberToken;
      els.ratingStrategy.value = cfg.ratingStrategy || 'highest';
      els.choiceStrategy.value = cfg.choiceStrategy === 'none' ? 'none' : 'best';
      els.fillRating.checked = cfg.fillRating !== false;
      els.fillChoice.checked = cfg.fillChoice !== false;
    });
  }

  function collect() {
    return {
      endpoint: els.endpoint.value.trim(),
      token: els.token.value.trim(),
      rememberToken: els.rememberToken.checked,
      ratingStrategy: els.ratingStrategy.value,
      choiceStrategy: els.choiceStrategy.value,
      fillRating: els.fillRating.checked,
      fillChoice: els.fillChoice.checked
    };
  }

  els.btnSave.addEventListener('click', function () {
    var cfg = collect();
    send({ type: 'SAVE_CONFIG', config: cfg }).then(function (res) {
      if (!res || !res.ok) {
        setMsg(els.msg, '保存失败：' + ((res && res.error) || '未知错误'), 'err');
        return;
      }
      setMsg(els.msg, '已保存', 'ok');
      setTimeout(function () {
        setMsg(els.msg, '', '');
      }, 2500);
    });
  });

  els.btnTest.addEventListener('click', function () {
    var cfg = collect();
    if (!cfg.endpoint) {
      setMsg(els.testMsg, '先填云函数地址', 'err');
      return;
    }
    if (!cfg.token) {
      setMsg(els.testMsg, '先填访问凭证', 'err');
      return;
    }
    setMsg(els.testMsg, '测试中…', '');
    els.btnTest.disabled = true;

    // 走后台发请求：与插件实际调用路径一致（简单请求，不触发预检）
    send({ type: 'TEST_AI', token: cfg.token, endpoint: cfg.endpoint })
      .then(function (res) {
        els.btnTest.disabled = false;
        if (!res || !res.ok) {
          setMsg(els.testMsg, '连接失败：' + ((res && res.error) || '未知错误'), 'err');
          return;
        }
        var first = res.answers && res.answers[0] ? res.answers[0].text : '';
        setMsg(
          els.testMsg,
          '连接正常，模型 ' + (res.model || '未知') + '。示例评语：' + String(first).slice(0, 40) + '…',
          'ok'
        );
      })
      .catch(function (e) {
        els.btnTest.disabled = false;
        setMsg(els.testMsg, '连接失败：' + (e && e.message ? e.message : e), 'err');
      });
  });

  load();

  // ---------- 版本与更新 ----------
  try {
    els.version.textContent = chrome.runtime.getManifest().version;
  } catch (e) {
    els.version.textContent = '未知';
  }

  els.btnCheckUpdate.addEventListener('click', function () {
    setMsg(els.updateMsg, '检查中…', '');
    els.btnCheckUpdate.disabled = true;
    send({ type: 'CHECK_UPDATE', force: true }).then(function (res) {
      els.btnCheckUpdate.disabled = false;
      if (!res || !res.ok) {
        setMsg(els.updateMsg, '检查失败：' + ((res && res.error) || '未知错误'), 'err');
        return;
      }
      var info = res.info || {};
      if (info.hasUpdate && info.url) {
        els.updateMsg.textContent = '有新版 v' + info.latest + '：';
        els.updateMsg.className = '';
        var a = document.createElement('a');
        a.href = info.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = '去下载';
        els.updateMsg.appendChild(a);
        return;
      }
      setMsg(els.updateMsg, '已经是最新版（v' + info.current + '）', 'ok');
    });
  });
})();
