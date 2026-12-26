(function () {
  'use strict';

  var statusEl = document.getElementById('status');
  var updateEl = document.getElementById('update');
  var btnFill = document.getElementById('btnFill');
  var btnUpdate = document.getElementById('btnUpdate');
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

  function send(msg) {
    return new Promise(function (resolve) {
      chrome.runtime.sendMessage(msg, function (res) {
        if (chrome.runtime.lastError) {
          resolve(null);
          return;
        }
        resolve(res || null);
      });
    });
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

  function showUpdate(info, checkedNow) {
    if (!info) {
      updateEl.style.display = 'none';
      return;
    }
    if (info.hasUpdate && info.url) {
      updateEl.style.display = '';
      updateEl.className = 'box warn';
      updateEl.textContent = '有新版 v' + info.latest + '（当前 v' + info.current + '）';
      var a = document.createElement('a');
      a.href = info.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = '下载';
      a.style.marginLeft = '6px';
      updateEl.appendChild(a);
      return;
    }
    if (checkedNow) {
      updateEl.style.display = '';
      updateEl.className = 'box ok';
      updateEl.textContent = '已经是最新版（v' + info.current + '）';
      return;
    }
    updateEl.style.display = 'none';
  }

  function checkUpdate(force) {
    btnUpdate.disabled = true;
    send({ type: 'CHECK_UPDATE', force: !!force }).then(function (res) {
      btnUpdate.disabled = false;
      if (!res || !res.ok) {
        updateEl.style.display = '';
        updateEl.className = 'box warn';
        updateEl.textContent = '检查更新失败：' + ((res && res.error) || '未知错误');
        return;
      }
      showUpdate(res.info, true);
    });
  }

  btnOptions.addEventListener('click', function () {
    chrome.runtime.openOptionsPage();
  });

  btnUpdate.addEventListener('click', function () {
    checkUpdate(true);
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
        setStatus('当前页面不是评估表单。请先进入某门课的评估页面。', 'warn');
        return;
      }
      if (res.pageType === 'unknown') {
        setStatus('当前页面不是评估表单。请先进入某门课的评估页面。', 'warn');
        return;
      }
      var label = res.pageType === 'course' ? '课程评估' : '教师评估';
      setStatus('已识别：' + label + '页面', 'ok', res.counts);
      btnFill.disabled = false;
    });
  });

  // 顺手读一次缓存里的更新信息，不发网络请求
  send({ type: 'CHECK_UPDATE', force: false }).then(function (res) {
    if (res && res.ok) showUpdate(res.info, false);
  });
})();
