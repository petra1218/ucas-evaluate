(function () {
  'use strict';

  var statusEl = document.getElementById('status');
  var btnFill = document.getElementById('btnFill');
  var btnOptions = document.getElementById('btnOptions');

  function setStatus(text, kind, counts) {
    statusEl.className = 'box' + (kind ? ' ' + kind : '');
    statusEl.textContent = text;
    if (counts) {
      var d = document.createElement('div');
      d.className = 'counts';
      d.textContent =
        '评分题 ' + counts.rating + ' · 选择题 ' + counts.choice + ' · 主观题 ' + counts.textarea;
      statusEl.appendChild(d);
    }
  }

  function queryActiveTab() {
    return new Promise(function (resolve) {
      chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        resolve(tabs && tabs[0] ? tabs[0] : null);
      });
    });
  }

  function ping(tabId) {
    return new Promise(function (resolve) {
      chrome.tabs.sendMessage(tabId, { type: 'PING' }, function (res) {
        if (chrome.runtime.lastError) {
          resolve(null);
          return;
        }
        resolve(res || null);
      });
    });
  }

  btnOptions.addEventListener('click', function () {
    chrome.runtime.openOptionsPage();
  });

  btnFill.addEventListener('click', function () {
    btnFill.disabled = true;
    btnFill.textContent = '填写中…';
    chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
      if (!tabs || !tabs[0]) return;
      chrome.tabs.sendMessage(tabs[0].id, { type: 'FILL_NOW' }, function () {
        window.close();
      });
    });
  });

  queryActiveTab().then(function (tab) {
    if (!tab || !tab.id) {
      setStatus('没有可操作的标签页。', 'warn');
      return;
    }
    ping(tab.id).then(function (res) {
      if (!res || !res.ok) {
        setStatus('当前页面不是评估表单。请先打开课程评估或教师评估页面。', 'warn');
        return;
      }
      if (res.pageType === 'unknown') {
        setStatus('当前页面不是评估表单。请先打开课程评估或教师评估页面。', 'warn');
        return;
      }
      var label = res.pageType === 'course' ? '课程评估' : '教师评估';
      setStatus('已识别：' + label + '页面', 'ok', res.counts);
      btnFill.disabled = false;
    });
  });
})();
