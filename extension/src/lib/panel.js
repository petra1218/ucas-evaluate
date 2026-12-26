/**
 * 页面内浮动面板（Shadow DOM 隔离样式）。
 *
 * 流程：识别页面 → 确认课程信息 → 选态度 → AI 生成评语 → 人工过目 → 一键填写。
 * 面板不提供「自动提交」，提交永远由用户自己点。
 *
 * 暴露到 window.__ucasEval.panel
 */
(function () {
  'use strict';

  const NS = (window.__ucasEval = window.__ucasEval || {});

  const ATTITUDES = [
    { key: 'both_like', title: '课和老师都满意', desc: '整体正面，可写一个具体优点' },
    { key: 'course_like', title: '课满意，老师一般', desc: '课程正面，教师中性不贬' },
    { key: 'teacher_like', title: '课一般，老师满意', desc: '教师正面，课程中性不贬' },
    { key: 'both_soso', title: '都不太满意', desc: '克制客观，只提建设性建议' }
  ];

  const CSS = [
    ':host{all:initial;position:fixed;right:16px;bottom:16px;z-index:2147483647;',
    'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;',
    'font-size:13px;line-height:1.5;color:#1f2329;}',
    '.wrap{width:340px;max-height:calc(100vh - 32px);display:flex;flex-direction:column;',
    'background:#fff;border:1px solid #dcdfe6;border-radius:10px;',
    'box-shadow:0 8px 28px rgba(0,0,0,.16);overflow:hidden;}',
    '.wrap.collapsed{width:auto;}',
    '.head{display:flex;align-items:center;gap:8px;padding:9px 12px;background:#f5f7fa;',
    'border-bottom:1px solid #e4e7ed;cursor:pointer;user-select:none;}',
    '.wrap.collapsed .head{border-bottom:none;}',
    '.title{font-weight:600;font-size:13px;flex:1;white-space:nowrap;}',
    '.badge{font-size:11px;padding:1px 6px;border-radius:9px;background:#ecf5ff;color:#409eff;}',
    '.badge.warn{background:#fdf6ec;color:#e6a23c;}',
    '.toggle{border:none;background:none;cursor:pointer;font-size:15px;color:#909399;padding:0 2px;}',
    '.body{padding:12px;overflow-y:auto;display:flex;flex-direction:column;gap:12px;}',
    '.wrap.collapsed .body{display:none;}',
    '.sec{display:flex;flex-direction:column;gap:6px;}',
    '.sec-h{font-size:11px;font-weight:600;color:#909399;letter-spacing:.04em;}',
    '.row{display:flex;gap:6px;align-items:center;}',
    '.row label{width:44px;flex:none;color:#606266;font-size:12px;}',
    'input[type=text],textarea{width:100%;box-sizing:border-box;padding:5px 8px;font-size:12px;',
    'font-family:inherit;color:inherit;background:#fff;border:1px solid #dcdfe6;border-radius:5px;outline:none;}',
    'input[type=text]:focus,textarea:focus{border-color:#409eff;}',
    'textarea{resize:vertical;min-height:52px;}',
    '.att{display:flex;flex-direction:column;gap:5px;}',
    '.att-item{display:flex;align-items:flex-start;gap:7px;padding:6px 8px;border:1px solid #e4e7ed;',
    'border-radius:6px;cursor:pointer;transition:border-color .12s,background .12s;}',
    '.att-item:hover{border-color:#c0c4cc;}',
    '.att-item.on{border-color:#409eff;background:#f0f8ff;}',
    '.att-item input{margin:2px 0 0;flex:none;}',
    '.att-main{flex:1;min-width:0;}',
    '.att-t{font-size:12px;font-weight:600;}',
    '.att-d{font-size:11px;color:#909399;}',
    '.btns{display:flex;gap:6px;flex-wrap:wrap;}',
    '.actionbar{position:sticky;bottom:-12px;margin:-4px -12px -12px;padding:10px 12px 12px;',
    'background:#fff;border-top:1px solid #ebeef5;display:flex;flex-direction:column;gap:8px;}',
    'button{font-family:inherit;font-size:12px;padding:6px 11px;border-radius:5px;cursor:pointer;',
    'border:1px solid #dcdfe6;background:#fff;color:#1f2329;transition:background .12s,opacity .12s;}',
    'button:hover{background:#f5f7fa;}',
    'button.primary{background:#409eff;border-color:#409eff;color:#fff;}',
    'button.primary:hover{background:#66b1ff;}',
    'button:disabled{opacity:.5;cursor:not-allowed;}',
    'button.link{border:none;background:none;color:#409eff;padding:2px 0;font-size:12px;}',
    '.status{font-size:12px;padding:6px 8px;border-radius:5px;background:#f5f7fa;color:#606266;',
    'word-break:break-all;}',
    '.status.ok{background:#f0f9eb;color:#67c23a;}',
    '.status.err{background:#fef0f0;color:#f56c6c;}',
    '.status.busy{background:#ecf5ff;color:#409eff;}',
    '.warn-box{font-size:11px;color:#e6a23c;background:#fdf6ec;border-radius:5px;padding:6px 8px;',
    'display:flex;flex-direction:column;gap:3px;}',
    '.ans-list{display:flex;flex-direction:column;gap:8px;}',
    '.choice-list{display:flex;flex-direction:column;gap:8px;}',
    '.choice{border:1px solid #ebeef5;border-radius:6px;padding:7px 8px;',
    'display:flex;flex-direction:column;gap:3px;}',
    '.choice-q{font-size:11px;color:#909399;margin-bottom:2px;word-break:break-all;}',
    '.choice-o{display:flex;align-items:flex-start;gap:6px;font-size:12px;cursor:pointer;',
    'padding:2px 4px;border-radius:4px;}',
    '.choice-o.on{background:#f0f8ff;}',
    '.choice-o input{margin:2px 0 0;flex:none;}',
    '.ans{border:1px solid #ebeef5;border-radius:6px;padding:7px 8px;}',
    '.ans-q{font-size:11px;color:#909399;margin-bottom:4px;word-break:break-all;}',
    '.ans textarea{min-height:56px;}',
    '.meta{font-size:11px;color:#909399;}',
    '.foot{display:flex;gap:12px;}',
    '.token-row{display:flex;gap:6px;align-items:center;}',
    '.token-row input{flex:1;min-width:0;}',
    '.remember{display:flex;align-items:center;gap:5px;font-size:11px;color:#909399;cursor:pointer;}',
    '.remember input{margin:0;flex:none;}',
    '.endpoint{font-size:11px;color:#909399;word-break:break-all;}',
    '@media (prefers-color-scheme:dark){',
    ':host{color:#e5e6eb;}',
    '.wrap{background:#1e1f23;border-color:#3a3c42;box-shadow:0 8px 28px rgba(0,0,0,.5);}',
    '.head{background:#25272c;border-color:#3a3c42;}',
    'input[type=text],textarea{background:#25272c;border-color:#3a3c42;color:#e5e6eb;}',
    '.att-item{border-color:#3a3c42;}',
    '.att-item.on{border-color:#409eff;background:#1a2a3a;}',
    'button{background:#25272c;border-color:#3a3c42;color:#e5e6eb;}',
    'button:hover{background:#2e3036;}',
    '.status{background:#25272c;color:#a8abb2;}',
    '.ans{border-color:#3a3c42;}',
    '.actionbar{background:#1e1f23;border-color:#3a3c42;}',
    '.choice{border-color:#3a3c42;}',
    '.choice-o.on{background:#1a2a3a;}',
    '}'
  ].join('');

  let host = null;
  let root = null;
  let els = {};
  let state = {
    scan: null,
    attitude: 'both_like',
    answers: {},
    choices: {},
    collapsed: false,
    busy: false
  };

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
        else if (k === 'rows') el.rows = props[k];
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
    ['btnGen', 'btnFill', 'btnUndo'].forEach(function (k) {
      if (els[k]) els[k].disabled = busy;
    });
  }

  function readCourse() {
    return {
      name: els.cName ? els.cName.value.trim() : '',
      teacher: els.cTeacher ? els.cTeacher.value.trim() : '',
      code: els.cCode ? els.cCode.value.trim() : ''
    };
  }

  function readExtra() {
    return els.extra ? els.extra.value.trim() : '';
  }

  /** 面板里现填的访问凭证，以及是否记住 */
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

  function setEndpointHint(text) {
    if (els.endpoint) els.endpoint.textContent = text || '';
  }

  function getAnswers() {
    syncAnswers();
    const out = {};
    Object.keys(state.answers).forEach(function (id) {
      const v = String(state.answers[id] || '').trim();
      if (v) out[id] = v;
    });
    return out;
  }

  /** 把输入框里用户改过的内容同步回 state，避免重新识别时丢失 */
  function syncAnswers() {
    if (!els.answerBoxes) return;
    Object.keys(els.answerBoxes).forEach(function (id) {
      state.answers[id] = els.answerBoxes[id].value;
    });
  }

  /** 面板里用户勾的选择题：{ 组名: [选项下标...] } */
  function getChoices() {
    return JSON.parse(JSON.stringify(state.choices));
  }

  function renderChoices() {
    const scan = state.scan;
    els.choiceWrap.textContent = '';
    if (!scan || !scan.choiceGroups.length) {
      els.choiceSec.style.display = 'none';
      return;
    }
    els.choiceSec.style.display = '';
    scan.choiceGroups.forEach(function (g) {
      const picked = state.choices[g.name] || [];
      const box = h('div', { class: 'choice', 'data-g': g.name });
      box.appendChild(h('div', { class: 'choice-q', text: g.label || g.name }));
      g.options.forEach(function (o) {
        const on = picked.indexOf(o.index) >= 0;
        const input = h('input', {
          type: g.type === 'checkbox' ? 'checkbox' : 'radio',
          name: 'ucas-eval-choice-' + g.name,
          checked: on,
          onchange: function () {
            const cur = (state.choices[g.name] || []).slice();
            if (g.type === 'checkbox') {
              const at = cur.indexOf(o.index);
              if (this.checked) {
                if (at < 0) cur.push(o.index);
              } else if (at >= 0) {
                cur.splice(at, 1);
              }
            } else {
              cur.length = 0;
              cur.push(o.index);
            }
            state.choices[g.name] = cur;
            // 只就地更新样式，不重建 DOM：重建会丢焦点，也会让连续点击失效
            const labels = box.querySelectorAll('.choice-o');
            for (let i = 0; i < labels.length; i++) {
              const inp = labels[i].querySelector('input');
              labels[i].classList.toggle('on', !!(inp && inp.checked));
            }
          }
        });
        box.appendChild(
          h('label', { class: 'choice-o' + (on ? ' on' : '') }, [
            input,
            h('span', { text: o.text || '选项 ' + (o.index + 1) })
          ])
        );
      });
      els.choiceWrap.appendChild(box);
    });
  }

  function renderAttitudes() {
    els.attWrap.textContent = '';
    ATTITUDES.forEach(function (a) {
      const on = state.attitude === a.key;
      const item = h(
        'label',
        { class: 'att-item' + (on ? ' on' : '') },
        [
          h('input', {
            type: 'radio',
            name: 'ucas-eval-att',
            checked: on,
            onchange: function () {
              state.attitude = a.key;
              // 就地更新样式，不重建 DOM
              const items = els.attWrap.querySelectorAll('.att-item');
              for (let i = 0; i < items.length; i++) {
                const inp = items[i].querySelector('input');
                items[i].classList.toggle('on', !!(inp && inp.checked));
              }
            }
          }),
          h('div', { class: 'att-main' }, [
            h('div', { class: 'att-t', text: a.title }),
            h('div', { class: 'att-d', text: a.desc })
          ])
        ]
      );
      els.attWrap.appendChild(item);
    });
  }

  function renderAnswers() {
    els.ansSec.textContent = '';
    els.answerBoxes = {};
    const scan = state.scan;
    if (!scan || !scan.textareas.length) {
      els.ansSec.style.display = 'none';
      return;
    }
    const ids = Object.keys(state.answers);
    if (!ids.length) {
      els.ansSec.style.display = 'none';
      return;
    }
    els.ansSec.style.display = '';
    const list = h('div', { class: 'ans-list' });
    scan.textareas.forEach(function (t) {
      if (state.answers[t.id] == null) return;
      const box = h('textarea', {
        rows: 3,
        value: state.answers[t.id],
        placeholder: '这一题的评语，可直接改'
      });
      els.answerBoxes[t.id] = box;
      list.appendChild(
        h('div', { class: 'ans' }, [
          h('div', { class: 'ans-q', text: t.label || '第 ' + (t.index + 1) + ' 题（未抓到题干）' }),
          box
        ])
      );
    });
    els.ansSec.appendChild(list);
  }

  function renderScan(scan) {
    // 重新识别页面时保留用户已经做的选择和改过的评语，
    // 只清掉页面上已经不存在的题目。
    syncAnswers();
    const groupNames = {};
    scan.choiceGroups.forEach(function (g) {
      groupNames[g.name] = true;
    });
    Object.keys(state.choices).forEach(function (k) {
      if (!groupNames[k]) delete state.choices[k];
    });
    const taIds = {};
    scan.textareas.forEach(function (t) {
      taIds[t.id] = true;
    });
    Object.keys(state.answers).forEach(function (k) {
      if (!taIds[k]) delete state.answers[k];
    });

    state.scan = scan;

    const typeLabel =
      scan.pageType === 'course' ? '课程评估' : scan.pageType === 'teacher' ? '教师评估' : '未识别页面';
    els.badge.textContent = typeLabel;
    els.badge.className = 'badge' + (scan.pageType === 'unknown' ? ' warn' : '');

    els.cName.value = scan.course.name || '';
    els.cTeacher.value = scan.course.teacher || '';
    els.cCode.value = scan.course.code || '';

    els.meta.textContent =
      '评分题 ' +
      scan.ratingGroups.length +
      ' · 选择题 ' +
      scan.choiceGroups.length +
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

    renderAnswers();
    renderChoices();
    setStatus('', '');
  }

  function mount(actions) {
    if (host) return;
    host = document.createElement('div');
    host.id = 'ucas-eval-panel-host';
    root = host.attachShadow({ mode: 'open' });
    root.appendChild(h('style', { text: CSS }));

    els.badge = h('span', { class: 'badge', text: '识别中' });
    els.meta = h('div', { class: 'meta' });
    els.warn = h('div', { class: 'warn-box' });
    els.cName = h('input', { type: 'text', placeholder: '如：高级软件工程' });
    els.cTeacher = h('input', { type: 'text', placeholder: '如：张三' });
    els.cCode = h('input', { type: 'text', placeholder: '选填' });
    els.extra = h('textarea', {
      rows: 2,
      placeholder: '选填：写一句你的真实感受，AI 会优先参考'
    });
    els.attWrap = h('div', { class: 'att' });
    els.token = h('input', {
      type: 'text',
      placeholder: '访问凭证（云函数 ACCESS_TOKEN）',
      spellcheck: 'false'
    });
    els.remember = h('input', { type: 'checkbox' });
    els.endpoint = h('div', { class: 'endpoint' });
    els.ansSec = h('div', { class: 'sec' });
    els.ansSec.style.display = 'none';
    els.choiceSec = h('div', { class: 'sec' });
    els.choiceSec.style.display = 'none';
    els.choiceWrap = h('div', { class: 'choice-list' });
    els.choiceSec.appendChild(h('div', { class: 'sec-h', text: '选择题（自己勾，不替你决定）' }));
    els.choiceSec.appendChild(els.choiceWrap);
    els.status = h('div', { class: 'status' });
    els.status.style.display = 'none';

    els.btnGen = h('button', {
      class: 'primary',
      text: 'AI 生成评语',
      onclick: function () {
        actions.onGenerate({
          course: readCourse(),
          attitude: state.attitude,
          extra: readExtra(),
          token: readToken(),
          rememberToken: readRemember()
        });
      }
    });
    els.btnFill = h('button', {
      class: 'primary',
      text: '一键填写',
      onclick: function () {
        actions.onFill({ course: readCourse(), answers: getAnswers() });
      }
    });
    els.btnUndo = h('button', {
      text: '撤销',
      onclick: function () {
        actions.onUndo();
      }
    });

    const head = h('div', { class: 'head' }, [
      h('span', { class: 'title', text: 'UCAS 评估助手' }),
      els.badge,
      h('button', {
        class: 'toggle',
        text: '–',
        onclick: function (e) {
          e.stopPropagation();
          toggleCollapse();
        }
      })
    ]);
    head.addEventListener('click', toggleCollapse);

    const wrap = h('div', { class: 'wrap' }, [
      head,
      h('div', { class: 'body' }, [
        h('div', { class: 'sec' }, [els.meta, els.warn]),
        section('课程信息（AI 生成评语时使用）', [
          h('div', { class: 'row' }, [h('label', { text: '课程' }), els.cName]),
          h('div', { class: 'row' }, [h('label', { text: '教师' }), els.cTeacher]),
          h('div', { class: 'row' }, [h('label', { text: '编号' }), els.cCode])
        ]),
        section('你的态度（决定评语的褒贬尺度）', [els.attWrap, els.extra]),
        section('AI 评语服务', [
          h('div', { class: 'token-row' }, [els.token]),
          h('label', { class: 'remember' }, [
            els.remember,
            h('span', { text: '在这台电脑上记住凭证' })
          ]),
          els.endpoint
        ]),
        h('div', { class: 'btns' }, [els.btnGen]),
        els.ansSec,
        els.choiceSec,
        h('div', { class: 'actionbar' }, [
          h('div', { class: 'btns' }, [els.btnFill, els.btnUndo]),
          els.status,
          h('div', { class: 'foot' }, [
            h('button', {
              class: 'link',
              text: '导出解析结果',
              onclick: function () {
                actions.onExport();
              }
            }),
            h('button', {
              class: 'link',
              text: '设置',
              onclick: function () {
                actions.onOpenOptions();
              }
            })
          ])
        ])
      ])
    ]);

    els.wrap = wrap;
    root.appendChild(wrap);
    renderAttitudes();
    document.documentElement.appendChild(host);
  }

  function toggleCollapse() {
    state.collapsed = !state.collapsed;
    els.wrap.classList.toggle('collapsed', state.collapsed);
    const btn = root.querySelector('.toggle');
    if (btn) btn.textContent = state.collapsed ? '+' : '–';
  }

  function setAnswers(answers) {
    state.answers = answers || {};
    renderAnswers();
  }

  NS.panel = {
    mount: mount,
    renderScan: renderScan,
    setStatus: setStatus,
    setBusy: setBusy,
    setAnswers: setAnswers,
    getAnswers: getAnswers,
    getChoices: getChoices,
    setToken: setToken,
    readToken: readToken,
    readRemember: readRemember,
    setEndpointHint: setEndpointHint,
    ATTITUDES: ATTITUDES
  };
})();
