/**
 * 页面内面板（Shadow DOM 隔离样式）。
 *
 * 形态：默认「停靠」在评估表单正上方（页面「课程评估」信息区里），跟着页面流走，
 * 不遮挡任何内容；拖动标题栏会切到「浮窗」模式，可以随便挪，右上角一键停靠回去。
 *
 * 流程：识别页面 → 选态度 → 点「一键填写」。
 * 点下去之后插件自己完成「生成评语 → 写进表单」，面板里不做预览；
 * 改了态度或补充说明再点一次，就按新参数重新生成、重新写。
 * 面板不提供「自动提交」，提交永远由用户自己点。
 *
 * 面板只显示它自己填了的东西；没自动填的题就空在页面上，不在这里列。
 *
 * 暴露到 window.__ucasEval.panel
 */
(function () {
  'use strict';

  const NS = (window.__ucasEval = window.__ucasEval || {});
  const policyLib = NS.policy;

  const UI_KEY = 'ucasEvalUi';

  const CSS = [
    ':host{all:initial;display:block;margin:10px 0;',
    'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;',
    'font-size:13px;line-height:1.5;color:#1f2329;}',
    '.wrap{width:100%;box-sizing:border-box;background:#fff;border:1px solid #dcdfe6;',
    'border-radius:8px;box-shadow:0 2px 10px rgba(0,0,0,.06);overflow:hidden;}',
    '.wrap.float{width:360px;max-height:calc(100vh - 40px);display:flex;flex-direction:column;',
    'box-shadow:0 8px 28px rgba(0,0,0,.18);}',
    '.wrap.float .meta{display:none;}',
    '.wrap.collapsed .body{display:none;}',
    '.head{display:flex;align-items:center;gap:8px;padding:7px 10px;background:#f5f7fa;',
    'border-bottom:1px solid #e4e7ed;cursor:move;user-select:none;flex-wrap:wrap;row-gap:5px;}',
    '.wrap.collapsed .head{border-bottom:none;}',
    '.title{font-weight:600;font-size:13px;white-space:nowrap;}',
    '.badge{font-size:11px;padding:1px 6px;border-radius:9px;background:#ecf5ff;color:#409eff;white-space:nowrap;}',
    '.badge.warn{background:#fdf6ec;color:#e6a23c;}',
    '.meta{font-size:11px;color:#909399;white-space:nowrap;}',
    '.spacer{flex:1;min-width:4px;}',
    '.upd{font-size:11px;color:#e6a23c;background:#fdf6ec;border:1px solid #f5dab1;',
    'border-radius:9px;padding:1px 8px;text-decoration:none;white-space:nowrap;}',
    '.upd:hover{text-decoration:underline;}',
    '.toggle{border:none;background:none;cursor:pointer;font-size:15px;color:#909399;padding:0 2px;}',
    '.body{padding:10px;display:flex;flex-direction:column;gap:8px;overflow-y:auto;}',
    '.main{display:flex;flex-wrap:wrap;align-items:center;gap:8px;}',
    '.att{display:flex;flex-wrap:wrap;gap:6px;}',
    '.att-item{display:inline-flex;align-items:center;gap:5px;padding:4px 9px;',
    'border:1px solid #e4e7ed;border-radius:14px;cursor:pointer;font-size:12px;',
    'transition:border-color .12s,background .12s,color .12s;}',
    '.att-item:hover{border-color:#c0c4cc;}',
    '.att-item.on{border-color:#409eff;background:#f0f8ff;color:#409eff;}',
    '.att-item input{margin:0;flex:none;}',
    '.plan{font-size:11px;color:#909399;flex-basis:100%;}',
    'input[type=text]{width:100%;box-sizing:border-box;padding:5px 8px;font-size:12px;',
    'font-family:inherit;color:inherit;background:#fff;border:1px solid #dcdfe6;border-radius:5px;outline:none;}',
    'input[type=text]:focus{border-color:#409eff;}',
    '.extra{flex:1 1 200px;min-width:160px;}',
    '.btns{display:flex;gap:6px;flex-wrap:wrap;}',
    'button{font-family:inherit;font-size:12px;padding:6px 11px;border-radius:5px;cursor:pointer;',
    'border:1px solid #dcdfe6;background:#fff;color:#1f2329;transition:background .12s,opacity .12s;}',
    'button:hover{background:#f5f7fa;}',
    'button.primary{background:#409eff;border-color:#409eff;color:#fff;}',
    'button.primary:hover{background:#66b1ff;}',
    'button:disabled{opacity:.5;cursor:not-allowed;}',
    'button.mini{font-size:11px;padding:2px 8px;border-radius:4px;color:#606266;}',
    'button.link{border:none;background:none;color:#409eff;padding:2px 0;font-size:12px;}',
    '.details{border-top:1px dashed #e4e7ed;padding-top:8px;display:flex;flex-direction:column;gap:10px;}',
    '.sec{display:flex;flex-direction:column;gap:6px;}',
    '.sec-h{font-size:11px;font-weight:600;color:#909399;letter-spacing:.04em;}',
    '.row{display:flex;gap:6px;align-items:center;}',
    '.row label{width:40px;flex:none;color:#606266;font-size:12px;}',
    '.token-line{display:flex;gap:6px;align-items:center;flex-wrap:wrap;row-gap:5px;}',
    '.token-line input[type=text]{flex:1 1 180px;min-width:120px;}',
    '.token-label{font-size:11px;color:#909399;white-space:nowrap;flex:none;}',
    '.remember{display:flex;align-items:center;gap:5px;font-size:11px;color:#909399;cursor:pointer;}',
    '.remember input{margin:0;flex:none;}',
    '.status{font-size:12px;padding:6px 8px;border-radius:5px;background:#f5f7fa;color:#606266;word-break:break-all;}',
    '.status.ok{background:#f0f9eb;color:#67c23a;}',
    '.status.err{background:#fef0f0;color:#f56c6c;}',
    '.status.busy{background:#ecf5ff;color:#409eff;}',
    '.warn-box{font-size:11px;color:#e6a23c;background:#fdf6ec;border-radius:5px;padding:6px 8px;',
    'display:flex;flex-direction:column;gap:3px;}',
    '.notice{font-size:12px;color:#606266;background:#f5f7fa;border-radius:5px;padding:6px 8px;}',
    '.wrap.float .main{flex-direction:column;align-items:stretch;}',
    '.wrap.float .extra{flex:none;}',
    '@media (prefers-color-scheme:dark){',
    ':host{color:#e5e6eb;}',
    '.wrap{background:#1e1f23;border-color:#3a3c42;box-shadow:0 8px 28px rgba(0,0,0,.5);}',
    '.head{background:#25272c;border-color:#3a3c42;}',
    'input[type=text]{background:#25272c;border-color:#3a3c42;color:#e5e6eb;}',
    '.att-item{border-color:#3a3c42;}',
    '.att-item.on{border-color:#409eff;background:#1a2a3a;color:#79bbff;}',
    'button{background:#25272c;border-color:#3a3c42;color:#e5e6eb;}',
    'button:hover{background:#2e3036;}',
    'button.mini{color:#a8abb2;}',
    '.status{background:#25272c;color:#a8abb2;}',
    '.notice{background:#25272c;color:#a8abb2;}',
    '.upd{background:#2a2418;border-color:#4a3d22;color:#e6a23c;}',
    '}'
  ].join('');

  let host = null;
  let root = null;
  let els = {};
  let actions = null;
  let state = {
    scan: null,
    policy: policyLib ? policyLib.DEFAULT_POLICY : null,
    attitude: 'both_like',
    attitudeChosen: false,
    collapsed: false,
    detailsOpen: false,
    mode: 'dock',
    pos: null,
    busy: false,
    update: null
  };

  // ---------- UI 状态持久化 ----------

  function uiSnapshot() {
    return {
      mode: state.mode,
      pos: state.pos,
      collapsed: state.collapsed,
      detailsOpen: state.detailsOpen,
      attitude: state.attitude
    };
  }

  function loadUiState() {
    return new Promise(function (resolve) {
      try {
        if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return resolve(null);
        chrome.storage.local.get(UI_KEY, function (items) {
          resolve((items && items[UI_KEY]) || null);
        });
      } catch (e) {
        resolve(null);
      }
    });
  }

  function saveUiState() {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return;
      const snap = uiSnapshot();
      const items = {};
      items[UI_KEY] = snap;
      chrome.storage.local.set(items);
    } catch (e) {
      /* 存不了就算了，不影响使用 */
    }
  }

  // ---------- 小工具 ----------

  function h(tag, props, children) {
    const el = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (k) {
        if (k === 'class') el.className = props[k];
        else if (k === 'text') el.textContent = props[k];
        else if (k === 'html') el.innerHTML = props[k];
        else if (k.indexOf('on') === 0 && typeof props[k] === 'function') {
          el.addEventListener(k.slice(2), props[k]);
        } else if (k === 'value') el.value = props[k];
        else if (k === 'checked') el.checked = !!props[k];
        else if (k === 'disabled') el.disabled = !!props[k];
        else if (k === 'type') el.type = props[k];
        else if (k === 'placeholder') el.placeholder = props[k];
        else if (k === 'href') el.href = props[k];
        else if (k === 'target') el.target = props[k];
        else if (k === 'title') el.title = props[k];
        else el.setAttribute(k, props[k]);
      });
    }
    (children || []).forEach(function (c) {
      if (c == null) return;
      el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return el;
  }

  function section(title, children) {
    return h('div', { class: 'sec' }, [h('div', { class: 'sec-h', text: title })].concat(children));
  }

  function setStatus(text, kind) {
    if (!els.status) return;
    els.status.textContent = text || '';
    els.status.className = 'status' + (kind ? ' ' + kind : '');
    els.status.style.display = text ? '' : 'none';
  }

  function setBusy(busy) {
    state.busy = busy;
    ['btnFill', 'btnUndo'].forEach(function (k) {
      if (els[k]) els[k].disabled = busy;
    });
  }

  function readCourse() {
    return {
      name: els.cName ? els.cName.value.trim() : '',
      teacher: els.cTeacher ? els.cTeacher.value.trim() : ''
    };
  }

  function readExtra() {
    return els.extra ? els.extra.value.trim() : '';
  }

  /** 面板里现填的访问凭证 */
  function readToken() {
    return els.token ? els.token.value.trim() : '';
  }

  function readRemember() {
    return !!(els.remember && els.remember.checked);
  }

  /** 把后台存的凭证回填到面板 */
  function setToken(token, remember) {
    if (els.token) els.token.value = token || '';
    if (els.remember) els.remember.checked = !!remember;
  }

  /** 点「一键填写」时交给内容脚本的全部参数 */
  function readInput() {
    return {
      course: readCourse(),
      attitude: state.attitude,
      extra: readExtra(),
      token: readToken(),
      rememberToken: readRemember()
    };
  }

  function currentAttitude() {
    return state.attitude;
  }

  // ---------- 渲染 ----------

  function renderAttitudes() {
    els.attWrap.textContent = '';
    const list = (state.policy && state.policy.attitudes) || [];
    const known = list.some(function (a) {
      return a.key === state.attitude;
    });
    // 用户没手动选过态度：以策略里的默认档为准（云端可以改默认档）
    if (!known || !state.attitudeChosen) {
      state.attitude =
        (state.policy && state.policy.defaultAttitude) || (list[0] && list[0].key) || 'both_like';
    }
    list.forEach(function (a) {
      const on = state.attitude === a.key;
      els.attWrap.appendChild(
        h('label', { class: 'att-item' + (on ? ' on' : ''), title: a.desc || '' }, [
          h('input', {
            type: 'radio',
            name: 'ucas-eval-att',
            checked: on,
            onchange: function () {
              state.attitude = a.key;
              state.attitudeChosen = true;
              const items = els.attWrap.querySelectorAll('.att-item');
              for (let i = 0; i < items.length; i++) {
                const inp = items[i].querySelector('input');
                items[i].classList.toggle('on', !!(inp && inp.checked));
              }
              renderPlan();
              saveUiState();
            }
          }),
          h('span', { text: a.title })
        ])
      );
    });
  }

  /** 当前态度下，各类评分题会选哪一档 */
  function renderPlan() {
    if (!els.plan) return;
    if (!policyLib || !state.scan || !state.scan.ratingGroups.length) {
      els.plan.textContent = '';
      els.plan.style.display = 'none';
      return;
    }
    const text = policyLib.describe(state.scan, state.policy, state.attitude);
    els.plan.textContent = text ? '评分计划：' + text : '';
    els.plan.style.display = text ? '' : 'none';
  }

  function renderScan(scan) {
    state.scan = scan;

    const typeLabel =
      scan.pageType === 'course' ? '课程评估' : scan.pageType === 'teacher' ? '教师评估' : '未识别页面';
    els.badge.textContent = typeLabel;
    els.badge.className = 'badge' + (scan.pageType === 'unknown' ? ' warn' : '');

    els.cName.value = scan.course.name || '';
    els.cTeacher.value = scan.course.teacher || '';

    els.meta.textContent =
      '评分题 ' +
      scan.ratingGroups.length +
      (scan.choiceGroups.length ? ' · 选择题 ' + scan.choiceGroups.length : '') +
      ' · 主观题 ' +
      scan.textareas.length;

    els.warn.textContent = '';
    if (scan.warnings.length) {
      els.warn.style.display = '';
      scan.warnings.forEach(function (w) {
        els.warn.appendChild(h('div', { text: '· ' + w }));
      });
    } else {
      els.warn.style.display = 'none';
    }

    renderPlan();
    setStatus('', '');
  }

  /** 云端下发的策略到了 */
  function setPolicy(policy) {
    state.policy = policy || (policyLib ? policyLib.DEFAULT_POLICY : null);
    renderAttitudes();
    renderPlan();
    renderNotice();
  }

  function renderNotice() {
    if (!els.notice) return;
    const text = (state.policy && state.policy.notice) || '';
    els.notice.textContent = text;
    els.notice.style.display = text ? '' : 'none';
  }

  /** 升级提醒：有新版才显示下载入口 */
  function setUpdate(info) {
    state.update = info || null;
    if (!els.upd) return;
    if (info && info.hasUpdate && info.url) {
      els.upd.href = info.url;
      els.upd.target = '_blank';
      els.upd.rel = 'noopener noreferrer';
      els.upd.textContent = '有新版 v' + info.latest + ' · 下载';
      els.upd.title = info.notes ? String(info.notes).slice(0, 200) : '';
      els.upd.style.display = '';
    } else {
      els.upd.style.display = 'none';
    }
  }

  // ---------- 停靠 / 浮窗 ----------

  /** 面板默认插在评估表单正上方，也就是页面「课程评估」信息区里 */
  function dockTarget() {
    const form =
      document.querySelector('form#regfrm') ||
      document.querySelector('.mc-body form') ||
      document.querySelector('form');
    if (form && form.parentElement) return { parent: form.parentElement, before: form };
    const mc = document.querySelector('.mc-body') || document.querySelector('#main-content');
    if (mc) return { parent: mc, before: mc.firstChild };
    return null;
  }

  function applyMode() {
    if (!host) return;
    const floating = state.mode === 'float';
    if (floating) {
      const pos = state.pos || { x: 24, y: 80 };
      host.style.position = 'fixed';
      host.style.left = Math.max(0, pos.x) + 'px';
      host.style.top = Math.max(0, pos.y) + 'px';
      host.style.width = 'auto';
      host.style.margin = '0';
      host.style.zIndex = '2147483647';
      if (host.parentElement !== document.documentElement) {
        document.documentElement.appendChild(host);
      }
    } else {
      host.style.position = '';
      host.style.left = '';
      host.style.top = '';
      host.style.width = '';
      host.style.margin = '';
      host.style.zIndex = '';
      const target = dockTarget();
      if (target) {
        if (host.parentElement !== target.parent || host.nextSibling !== target.before) {
          target.parent.insertBefore(host, target.before);
        }
      } else if (host.parentElement !== document.documentElement) {
        document.documentElement.appendChild(host);
      }
    }
    if (els.wrap) els.wrap.classList.toggle('float', floating);
    if (els.btnMode) els.btnMode.textContent = floating ? '停靠到顶部' : '浮窗';
  }

  function setMode(mode) {
    state.mode = mode === 'float' ? 'float' : 'dock';
    if (state.mode === 'float' && !state.pos) {
      const r = host ? host.getBoundingClientRect() : null;
      state.pos = r ? { x: Math.round(r.x), y: Math.round(r.y) } : { x: 24, y: 80 };
    }
    applyMode();
    saveUiState();
  }

  /** 标题栏拖动：拖起来就切成浮窗，松手记住位置 */
  function bindDrag(head) {
    let start = null;
    let dragging = false;
    let suppressClick = false;

    head.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      if (e.target.closest('button,a,input,textarea,label')) return;
      const r = host.getBoundingClientRect();
      start = { x: e.clientX, y: e.clientY, dx: e.clientX - r.left, dy: e.clientY - r.top };
      dragging = false;
      suppressClick = false;
    });

    window.addEventListener('pointermove', function (e) {
      if (!start) return;
      const moved = Math.abs(e.clientX - start.x) + Math.abs(e.clientY - start.y);
      if (!dragging) {
        if (moved < 6) return;
        dragging = true;
        suppressClick = true;
        if (state.mode !== 'float') {
          state.mode = 'float';
          state.pos = { x: e.clientX - start.dx, y: e.clientY - start.dy };
          applyMode();
        }
      }
      state.pos = { x: Math.max(0, e.clientX - start.dx), y: Math.max(0, e.clientY - start.dy) };
      host.style.left = state.pos.x + 'px';
      host.style.top = state.pos.y + 'px';
    });

    window.addEventListener('pointerup', function () {
      if (!start) return;
      const wasDragging = dragging;
      start = null;
      dragging = false;
      if (wasDragging) {
        saveUiState();
        setTimeout(function () {
          suppressClick = false;
        }, 0);
      }
    });

    head.addEventListener('click', function (e) {
      if (suppressClick) {
        suppressClick = false;
        return;
      }
      // 标题栏上的按钮、链接自己处理，别顺手把面板折叠了
      const t = e.target;
      if (t && t.closest && t.closest('button,a,input,textarea,label')) return;
      toggleCollapse();
    });
  }

  function toggleCollapse() {
    state.collapsed = !state.collapsed;
    els.wrap.classList.toggle('collapsed', state.collapsed);
    if (els.toggle) els.toggle.textContent = state.collapsed ? '+' : '–';
    saveUiState();
  }

  function setDetailsOpen(open) {
    state.detailsOpen = !!open;
    if (els.details) els.details.style.display = state.detailsOpen ? '' : 'none';
    if (els.btnDetails) els.btnDetails.textContent = state.detailsOpen ? '收起详情' : '详情';
    saveUiState();
  }

  // ---------- 挂载 ----------

  function mount(actionsIn) {
    if (host) return;
    actions = actionsIn || {};
    host = document.createElement('div');
    host.id = 'ucas-eval-panel-host';
    root = host.attachShadow({ mode: 'open' });
    root.appendChild(h('style', { text: CSS }));

    els.badge = h('span', { class: 'badge', text: '识别中' });
    els.meta = h('span', { class: 'meta' });
    els.upd = h('a', { class: 'upd', text: '' });
    els.upd.style.display = 'none';
    els.warn = h('div', { class: 'warn-box' });
    els.warn.style.display = 'none';
    els.notice = h('div', { class: 'notice' });
    els.notice.style.display = 'none';
    els.cName = h('input', { type: 'text', placeholder: '如：高级软件工程' });
    els.cTeacher = h('input', { type: 'text', placeholder: '如：张三' });
    els.extra = h('input', {
      type: 'text',
      class: 'extra',
      placeholder: '选填：写一句你的真实感受，AI 会优先参考'
    });
    els.attWrap = h('div', { class: 'att' });
    els.plan = h('div', { class: 'plan' });
    els.token = h('input', {
      type: 'text',
      placeholder: '访问凭证（云函数 ACCESS_TOKEN）',
      spellcheck: 'false'
    });
    els.remember = h('input', { type: 'checkbox' });
    els.status = h('div', { class: 'status' });
    els.status.style.display = 'none';

    els.btnFill = h('button', {
      class: 'primary',
      text: '一键填写',
      title: '生成评语并直接写进表单；改了参数再点一次会重新生成',
      onclick: function () {
        actions.onFill(readInput());
      }
    });
    els.btnUndo = h('button', {
      text: '撤销',
      onclick: function () {
        actions.onUndo();
      }
    });
    els.btnMode = h('button', {
      class: 'mini',
      text: '浮窗',
      title: '拖动标题栏也能变成浮窗',
      onclick: function (e) {
        e.stopPropagation();
        setMode(state.mode === 'float' ? 'dock' : 'float');
      }
    });
    els.btnDetails = h('button', {
      class: 'mini',
      text: '详情',
      onclick: function (e) {
        e.stopPropagation();
        setDetailsOpen(!state.detailsOpen);
      }
    });
    els.toggle = h('button', {
      class: 'toggle',
      text: '–',
      onclick: function (e) {
        e.stopPropagation();
        toggleCollapse();
      }
    });

    els.btnExport = h('button', {
      class: 'mini',
      text: '导出解析结果',
      title: '把当前页面识别到的题目结构复制到剪贴板',
      onclick: function (e) {
        e.stopPropagation();
        actions.onExport();
      }
    });
    els.btnUpdate = h('button', {
      class: 'mini',
      text: '检查更新',
      onclick: function (e) {
        e.stopPropagation();
        actions.onCheckUpdate && actions.onCheckUpdate();
      }
    });
    els.btnOptions = h('button', {
      class: 'mini',
      text: '设置',
      onclick: function (e) {
        e.stopPropagation();
        actions.onOpenOptions();
      }
    });

    const head = h('div', { class: 'head' }, [
      h('span', { class: 'title', text: 'UCAS 评估助手' }),
      els.badge,
      els.meta,
      h('span', { class: 'spacer' }),
      els.upd,
      els.btnExport,
      els.btnUpdate,
      els.btnOptions,
      els.btnMode,
      els.btnDetails,
      els.toggle
    ]);
    bindDrag(head);

    els.details = h('div', { class: 'details' }, [
      section('课程信息（AI 生成评语时使用）', [
        h('div', { class: 'row' }, [h('label', { text: '课程' }), els.cName]),
        h('div', { class: 'row' }, [h('label', { text: '教师' }), els.cTeacher])
      ])
    ]);
    els.details.style.display = 'none';

    const wrap = h('div', { class: 'wrap' }, [
      head,
      h('div', { class: 'body' }, [
        els.notice,
        els.warn,
        h('div', { class: 'main' }, [
          els.attWrap,
          els.extra,
          h('div', { class: 'btns' }, [els.btnFill, els.btnUndo])
        ]),
        h('div', { class: 'token-line' }, [
          h('span', { class: 'token-label', text: '访问凭证' }),
          els.token,
          h('label', { class: 'remember' }, [els.remember, h('span', { text: '记住' })])
        ]),
        els.plan,
        els.details,
        els.status
      ])
    ]);

    els.wrap = wrap;
    root.appendChild(wrap);
    renderAttitudes();
    renderNotice();
    applyMode();

    // 恢复上次的形态与位置
    loadUiState().then(function (saved) {
      if (!saved || !host) return;
      if (saved.mode === 'float' || saved.mode === 'dock') state.mode = saved.mode;
      if (saved.pos && typeof saved.pos.x === 'number' && typeof saved.pos.y === 'number') {
        state.pos = { x: saved.pos.x, y: saved.pos.y };
      }
      if (typeof saved.attitude === 'string' && saved.attitude) {
        state.attitude = saved.attitude;
        state.attitudeChosen = true;
      }
      if (saved.collapsed) {
        state.collapsed = true;
        els.wrap.classList.add('collapsed');
        if (els.toggle) els.toggle.textContent = '+';
      }
      renderAttitudes();
      renderPlan();
      applyMode();
      if (saved.detailsOpen) setDetailsOpen(true);
    });
  }

  NS.panel = {
    mount: mount,
    renderScan: renderScan,
    setStatus: setStatus,
    setBusy: setBusy,
    readInput: readInput,
    setToken: setToken,
    readToken: readToken,
    readRemember: readRemember,
    setPolicy: setPolicy,
    setUpdate: setUpdate,
    setMode: setMode,
    setDetailsOpen: setDetailsOpen,
    currentAttitude: currentAttitude
  };
})();
