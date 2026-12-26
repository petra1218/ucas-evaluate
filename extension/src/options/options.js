(function () {
  'use strict';

  var DEFAULT_CONFIG = {
    endpoint: '',
    token: '',
    ratingStrategy: 'highest',
    choiceStrategy: 'none',
    fillRating: true,
    fillChoice: true
  };

  var els = {
    endpoint: document.getElementById('endpoint'),
    token: document.getElementById('token'),
    ratingStrategy: document.getElementById('ratingStrategy'),
    choiceStrategy: document.getElementById('choiceStrategy'),
    fillRating: document.getElementById('fillRating'),
    fillChoice: document.getElementById('fillChoice'),
    btnSave: document.getElementById('btnSave'),
    btnTest: document.getElementById('btnTest'),
    msg: document.getElementById('msg'),
    testMsg: document.getElementById('testMsg')
  };

  function setMsg(el, text, kind) {
    el.textContent = text || '';
    el.className = kind || '';
  }

  function load() {
    chrome.storage.local.get(DEFAULT_CONFIG, function (items) {
      var cfg = Object.assign({}, DEFAULT_CONFIG, items || {});
      els.endpoint.value = cfg.endpoint || '';
      els.token.value = cfg.token || '';
      els.ratingStrategy.value = cfg.ratingStrategy || 'highest';
      els.choiceStrategy.value = cfg.choiceStrategy || 'none';
      els.fillRating.checked = cfg.fillRating !== false;
      els.fillChoice.checked = cfg.fillChoice !== false;
    });
  }

  function collect() {
    return {
      endpoint: els.endpoint.value.trim(),
      token: els.token.value.trim(),
      ratingStrategy: els.ratingStrategy.value,
      choiceStrategy: els.choiceStrategy.value,
      fillRating: els.fillRating.checked,
      fillChoice: els.fillChoice.checked
    };
  }

  els.btnSave.addEventListener('click', function () {
    var cfg = collect();
    chrome.storage.local.set(cfg, function () {
      if (chrome.runtime.lastError) {
        setMsg(els.msg, '保存失败：' + chrome.runtime.lastError.message, 'err');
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

    fetch(cfg.endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-eval-token': cfg.token },
      body: JSON.stringify({
        token: cfg.token,
        course: { name: '连接测试', teacher: '测试' },
        attitude: 'both_like',
        questions: [{ id: 1, label: '你认为本课程的教学内容如何？' }]
      })
    })
      .then(function (res) {
        return res.text().then(function (text) {
          var data = null;
          try {
            data = JSON.parse(text);
          } catch (e) {
            throw new Error('返回的不是 JSON（HTTP ' + res.status + '）');
          }
          if (!res.ok || !data || data.ok !== true) {
            throw new Error((data && data.error) || 'HTTP ' + res.status);
          }
          var first = data.answers && data.answers[0] ? data.answers[0].text : '';
          setMsg(
            els.testMsg,
            '连接正常，模型 ' + (data.model || '未知') + '。示例评语：' + String(first).slice(0, 40) + '…',
            'ok'
          );
        });
      })
      .catch(function (e) {
        setMsg(els.testMsg, '连接失败：' + (e && e.message ? e.message : e), 'err');
      })
      .finally(function () {
        els.btnTest.disabled = false;
      });
  });

  load();
})();
