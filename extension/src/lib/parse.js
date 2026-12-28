/**
 * 页面解析：把评估表单拆成「评分题 / 选择题 / 主观题」三类结构化数据。
 *
 * 设计取向：不依赖具体的 class 名或表格结构，而是按 input 的 name 分组，
 * 再从分值或选项文案推断题型。这样页面改版时不容易整体失效。
 *
 * 暴露到 window.__ucasEval.parse
 */
(function () {
  'use strict';

  const NS = (window.__ucasEval = window.__ucasEval || {});

  /** 常见量表文案，从低到高。用于给没有数字 value 的评分题打分。 */
  const SCALES = [
    ['非常不满意', '不满意', '一般', '满意', '非常满意'],
    ['很不满意', '不满意', '一般', '满意', '很满意'],
    ['非常不同意', '不同意', '一般', '同意', '非常同意'],
    ['非常不符合', '不符合', '一般', '符合', '非常符合'],
    ['很差', '差', '一般', '好', '很好'],
    ['非常少', '少', '一般', '多', '非常多'],
    ['从不', '很少', '有时', '经常', '总是'],
    ['完全不了解', '不太了解', '一般', '比较了解', '非常了解'],
    ['非常不感兴趣', '不感兴趣', '一般', '比较感兴趣', '非常感兴趣'],
    ['非常不积极', '不积极', '一般', '比较积极', '非常积极']
  ];

  /**
   * 课程信息字段名，按「更具体的优先」排列，避免「课程」抢走「课程编号」。
   *
   * 教师评估页（/evaluate/evaluateTeacher/）的主语是老师，标签可能写成
   * 「当前评估教师」「被评估教师」，课程名退成「所属课程」。两边标签一起收，
   * 课程页不会因此多认字段（这些标签在课程页不存在），教师页也能认出来。
   */
  const COURSE_FIELDS = [
    { key: 'code', names: ['课程编号', '课程代码', '课程号', '选课编号'] },
    {
      key: 'teacher',
      names: [
        '当前评估教师', '被评估教师', '评估教师', '授课教师', '任课教师',
        '主讲教师', '教师姓名', '任课老师', '教师', '老师'
      ]
    },
    { key: 'name', names: ['当前评估课程', '所属课程', '课程名称', '课程名', '课程'] },
    { key: 'dept', names: ['所属院系', '开课院系', '所属学院', '开课学院', '院系', '学院'] }
  ];

  function norm(text) {
    return String(text == null ? '' : text)
      .replace(/ /g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** 纯序号文本，如「1.1」「2」「（3）」，不能当题干 */
  function isIndexText(t) {
    return /^[\d.\s、()（）一二三四五六七八九十]+$/.test(t);
  }

  /** 像题干：带题号，或以「（单选题）/（多选题）」这类题型后缀结尾 */
  function isTitleText(t) {
    return /^\s*\d+\s*[.、．)]/.test(t) || /[（(]\s*(单选|多选|填空|问答|简答)题\s*[)）]\s*$/.test(t);
  }

  /**
   * 元素是否真的渲染出来了。
   * 页面里常有隐藏的问卷模板 / 其它课程的题目副本，它们照样能被 querySelector 选中，
   * 面板一旦把它们列出来就成了「页面上没有的题目」。
   */
  function isVisible(el) {
    if (!el) return false;
    let n = el;
    while (n && n.nodeType === 1) {
      const st = window.getComputedStyle(n);
      if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
      n = n.parentElement;
    }
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  /** 页面类型：course / teacher / unknown */
  function detectPageType() {
    const href = location.href;
    if (href.indexOf('/evaluate/evaluateCourse/') >= 0) return 'course';
    if (href.indexOf('/evaluate/evaluateTeacher/') >= 0) return 'teacher';
    return 'unknown';
  }

  /** 取表头里对应列的文字，用作评分题的选项文案 */
  function headerTextFor(input) {
    const cell = input.closest('td,th');
    if (!cell) return '';
    const row = cell.parentElement;
    const table = input.closest('table');
    if (!row || !table) return '';
    const headRow = table.querySelector('thead tr');
    if (!headRow) return '';
    const idx = Array.prototype.indexOf.call(row.children, cell);
    if (idx < 0) return '';
    const headCell = headRow.children[idx];
    return headCell ? norm(headCell.textContent) : '';
  }

  /** 取某个 input 的选项文案 */
  function optionTextOf(input) {
    const label = input.closest('label');
    if (label) {
      const t = norm(label.textContent);
      if (t) return t;
    }
    const next = input.nextElementSibling;
    if (next) {
      const t = norm(next.textContent);
      if (t) return t;
    }
    const cell = input.closest('td,th,li');
    if (cell) {
      const t = norm(cell.textContent);
      if (t) return t;
    }
    // 选项文字是 input 后面的裸文本节点时，只能从父容器整体文本里拿
    const parent = input.parentElement;
    if (parent && parent.querySelectorAll('input').length === 1) {
      const t = norm(parent.textContent);
      if (t) return t;
    }
    // 表格里的评分题：单元格内没有文字，用表头列名（非常满意 / 一般 …）
    const header = headerTextFor(input);
    if (header) return header;
    return norm(input.value);
  }

  /**
   * 找题干：优先取同一行里「不含任何输入控件」的单元格（跳过纯序号，取最长的），
   * 其次取同单元格内非选项文案，再其次向上找相邻的文本节点容器。
   */
  function labelOf(el, optionTexts) {
    const row = el.closest('tr');
    if (row) {
      const cells = Array.prototype.slice.call(row.querySelectorAll('th,td'));
      // 第一轮：完全不含输入控件的单元格，跳过序号，取文本最长的
      let best = '';
      for (let i = 0; i < cells.length; i++) {
        const c = cells[i];
        if (c.querySelector('input,textarea,select')) continue;
        const t = norm(c.textContent);
        if (!t || t.length < 2 || t.length > 300) continue;
        if (isIndexText(t)) continue;
        if (t.length > best.length) best = t;
      }
      if (best) return best;
      // 第二轮：含控件但文案不是选项文案的单元格
      for (let i = 0; i < cells.length; i++) {
        const c = cells[i];
        const t = norm(c.textContent);
        if (!t || t.length < 2 || t.length > 300) continue;
        if (isIndexText(t)) continue;
        if (optionTexts && optionTexts.indexOf(t) >= 0) continue;
        return t;
      }
      // 第三轮：往上的几行里找问题文本
      let prev = row.previousElementSibling;
      for (let i = 0; i < 3 && prev; i++, prev = prev.previousElementSibling) {
        const t = norm(prev.textContent);
        if (t && t.length >= 2 && t.length <= 300 && !isIndexText(t)) return t;
      }
    }

    // 通用：向上爬，找相邻兄弟里的文本。
    // 同一层里优先挑「带题号 / 带题型后缀」的那种，那才是题干；
    // 找不到再退回任意一段不含控件的文本。
    let node = el;
    for (let depth = 0; depth < 6 && node && node !== document.body; depth++) {
      const texts = [];
      let prev = node.previousElementSibling;
      for (let i = 0; i < 4 && prev; i++, prev = prev.previousElementSibling) {
        if (prev.querySelector && prev.querySelector('input,textarea,select')) continue;
        const t = norm(prev.textContent);
        if (t && t.length >= 2 && t.length <= 300 && !isIndexText(t)) texts.push(t);
      }
      for (let i = 0; i < texts.length; i++) {
        if (isTitleText(texts[i])) return texts[i];
      }
      if (texts.length) return texts[0];
      node = node.parentElement;
    }

    // 兜底：父容器自身文本去掉选项文案
    const parent = el.parentElement;
    if (parent) {
      let t = norm(parent.textContent);
      (optionTexts || []).forEach(function (ot) {
        if (ot) t = t.split(ot).join(' ');
      });
      t = norm(t);
      if (t && t.length >= 2 && t.length <= 300) return t;
    }
    return '';
  }

  /** 所有 option 的 value 都是互不相同的数字 → 视为评分题，返回分值数组 */
  function numericScores(options) {
    const nums = [];
    for (let i = 0; i < options.length; i++) {
      const v = String(options[i].value);
      if (!/^-?\d+(\.\d+)?$/.test(v)) return null;
      nums.push(Number(v));
    }
    const uniq = {};
    for (let i = 0; i < nums.length; i++) uniq[nums[i]] = true;
    if (Object.keys(uniq).length !== nums.length) return null;
    return nums;
  }

  /** 选项文案能整体对齐某个量表 → 视为评分题，返回量表位置数组 */
  function scaleScores(options) {
    const texts = options.map(function (o) {
      return o.text;
    });
    for (let s = 0; s < SCALES.length; s++) {
      const scale = SCALES[s];
      const idx = [];
      let ok = true;
      for (let i = 0; i < texts.length; i++) {
        let best = -1;
        let bestLen = 0;
        for (let k = 0; k < scale.length; k++) {
          if (texts[i].indexOf(scale[k]) >= 0 && scale[k].length > bestLen) {
            best = k;
            bestLen = scale[k].length;
          }
        }
        if (best < 0) {
          ok = false;
          break;
        }
        idx.push(best);
      }
      if (!ok) continue;
      const uniq = {};
      for (let i = 0; i < idx.length; i++) uniq[idx[i]] = true;
      if (Object.keys(uniq).length !== idx.length) continue;
      return idx;
    }
    return null;
  }

  /** 页面里常见的其它标签，用来在纯文本里切分值的边界 */
  const STOP_LABELS = [
    '所属院系', '开课单位', '课程性质', '课程类别', '考核方式',
    '学期', '学分', '上课时间', '选课人数', '选课时间'
  ];

  /** 所有已知标签名，长名优先，避免「课程」抢在「当前评估课程」前面匹配 */
  function allLabelNames() {
    const names = [];
    COURSE_FIELDS.forEach(function (f) {
      f.names.forEach(function (n) {
        if (names.indexOf(n) < 0) names.push(n);
      });
    });
    STOP_LABELS.forEach(function (n) {
      if (names.indexOf(n) < 0) names.push(n);
    });
    names.sort(function (a, b) {
      return b.length - a.length;
    });
    return names;
  }

  /** 取某个元素之前、同一父容器内的全部文本 */
  function precedingText(el) {
    const parent = el.parentElement;
    if (!parent) return '';
    let out = '';
    const walker = document.createTreeWalker(parent, NodeFilter.SHOW_TEXT, null);
    let node;
    while ((node = walker.nextNode())) {
      if (el.contains(node)) break;
      out += node.nodeValue;
    }
    return norm(out);
  }

  /** 从页面文本里抽取「已知标签：值」对 */
  function findPairs(text) {
    const names = allLabelNames();
    const re = new RegExp('(' + names.join('|') + ')\\s*[：:]\\s*', 'g');
    const marks = [];
    let m;
    while ((m = re.exec(text)) !== null) {
      marks.push({ label: m[1], valueStart: re.lastIndex, start: m.index });
    }
    return marks.map(function (mk, i) {
      const end = i + 1 < marks.length ? marks[i + 1].start : text.length;
      return { label: mk.label, value: cutAtLabel(text.slice(mk.valueStart, end)) };
    });
  }

  /** 值里如果又出现了「已知标签：」，从那里截断 */
  function cutAtLabel(value) {
    const names = allLabelNames();
    const re = new RegExp('(' + names.join('|') + ')\\s*[：:]', 'g');
    let m;
    while ((m = re.exec(value)) !== null) {
      if (m.index > 0) return value.slice(0, m.index);
    }
    return value;
  }

  function assignCourseField(info, labelRaw, valueRaw) {
    const label = norm(labelRaw).replace(/[：:]+\s*$/, '');
    const value = norm(valueRaw)
      .replace(/^[：:]\s*/, '')
      .replace(/[；;，,\s]+$/, '');
    if (!value || value.length > 120) return;
    for (let i = 0; i < COURSE_FIELDS.length; i++) {
      const f = COURSE_FIELDS[i];
      if (info[f.key]) continue;
      if (f.names.indexOf(label) >= 0) {
        info[f.key] = value;
        return;
      }
    }
  }

  /**
   * 抓课程名 / 教师名 / 课程号，抓不到就留空让用户在面板里补。
   *
   * 优先按 DOM 结构取：值通常被包在 <strong> 里，标签是它前面的文本。
   * 这种方式不受「标签和值都是中文、无法靠正则切分」的困扰。
   */
  function extractCourseInfo() {
    const info = { name: '', teacher: '', code: '', dept: '' };

    // 形态 C（首选）：叶子元素是值，紧邻其前的文本以「标签：」结尾
    const leaves = document.querySelectorAll('strong,b,em,span,a,td,th,dd,li,label');
    for (let i = 0; i < leaves.length; i++) {
      const el = leaves[i];
      if (el.children.length > 0) continue;
      if (el.querySelector('input,textarea,select')) continue;
      const value = norm(el.textContent);
      if (!value || value.length > 120) continue;
      const before = precedingText(el);
      const m = before.match(/([一-龥A-Za-z]{2,12})\s*[：:]\s*$/);
      if (!m) continue;
      assignCourseField(info, m[1], value);
    }

    // 形态 A（兜底）：整段文本里的「已知标签：值」
    const blocks = document.querySelectorAll('p,div,li,td,th,dd,span');
    for (let i = 0; i < blocks.length; i++) {
      const el = blocks[i];
      if (el.children.length > 4) continue;
      if (el.querySelector('input,textarea,select')) continue;
      const t = norm(el.textContent);
      if (!t || t.length > 200) continue;
      const pairs = findPairs(t);
      for (let p = 0; p < pairs.length; p++) {
        assignCourseField(info, pairs[p].label, pairs[p].value);
      }
    }

    // 形态 B（兜底）：当前元素只是标签，值在相邻兄弟里
    const labels = document.querySelectorAll('td,th,dt,label,span,strong,b');
    for (let i = 0; i < labels.length; i++) {
      const el = labels[i];
      if (el.children.length > 0) continue;
      const t = norm(el.textContent);
      const bare = t.replace(/[：:]/g, '').trim();
      if (!bare || bare.length > 12) continue;
      const next = el.nextElementSibling;
      if (next) assignCourseField(info, t, next.textContent);
      const parentNext = el.parentElement && el.parentElement.nextElementSibling;
      if (parentNext) assignCourseField(info, t, parentNext.textContent);
    }

    // 抓不到就留空，交给用户在面板里补；不用页面标题兜底，
    // 因为标题往往是「课程评估」这类通用词，反而误导。
    return info;
  }

  /** 扫描整页表单 */
  function scanForm() {
    const pageType = detectPageType();
    const warnings = [];

    // ---------- 单选 / 复选：按 name 分组 ----------
    const groupMap = {};
    const groupOrder = [];
    const skipped = { hiddenInputs: 0, hiddenTextareas: 0, junkGroups: 0 };
    const inputs = document.querySelectorAll('input[type="radio"], input[type="checkbox"]');
    for (let i = 0; i < inputs.length; i++) {
      const input = inputs[i];
      const name = input.name;
      if (!name) continue;
      // 隐藏的模板题 / 其它课程题目副本：页面上看不到，不能进面板
      if (!isVisible(input)) {
        skipped.hiddenInputs++;
        continue;
      }
      if (!groupMap[name]) {
        groupMap[name] = { name: name, type: input.type, inputs: [] };
        groupOrder.push(name);
      }
      groupMap[name].inputs.push(input);
    }

    const ratingGroups = [];
    const choiceGroups = [];

    groupOrder.forEach(function (name) {
      const g = groupMap[name];
      if (g.inputs.length < 2) {
        skipped.junkGroups++;
        return;
      }
      const options = g.inputs.map(function (input) {
        return { input: input, value: input.value, text: optionTextOf(input) };
      });
      const optionTexts = options.map(function (o) {
        return o.text;
      });
      const label = labelOf(g.inputs[0], optionTexts);

      // 既没题干、选项又全是空文字：多半是页面模板残留，不当题目
      const hasOptionText = optionTexts.some(function (t) {
        return !!t;
      });
      if (!label && !hasOptionText) {
        skipped.junkGroups++;
        return;
      }

      const nums = numericScores(options);
      const scale = nums ? null : scaleScores(options);
      const scores = nums || scale;

      const base = {
        name: name,
        type: g.type,
        label: label,
        options: options.map(function (o, idx) {
          return {
            index: idx,
            input: o.input, // 填写时要用，必须保留元素引用
            value: o.value,
            text: o.text,
            score: scores ? scores[idx] : null
          };
        }),
        selectedIndex: (function () {
          for (let i = 0; i < g.inputs.length; i++) {
            if (g.inputs[i].checked) return i;
          }
          return -1;
        })()
      };

      if (scores && options.length >= 3) {
        base.kind = 'rating';
        base.scoreSource = nums ? 'value' : 'text';
        ratingGroups.push(base);
      } else {
        base.kind = 'choice';
        choiceGroups.push(base);
      }
    });

    // ---------- 主观题：textarea ----------
    const textareas = [];
    const taList = document.querySelectorAll('textarea');
    for (let i = 0; i < taList.length; i++) {
      const ta = taList[i];
      if (!isVisible(ta)) {
        skipped.hiddenTextareas++;
        continue;
      }
      const minAttr = parseInt(ta.getAttribute('minlength'), 10);
      const maxAttr = parseInt(ta.getAttribute('maxlength'), 10);
      const idx = textareas.length;
      textareas.push({
        index: idx,
        id: 't' + (idx + 1),
        label: labelOf(ta, null),
        value: ta.value || '',
        minLength: Number.isFinite(minAttr) ? minAttr : 0,
        maxLength: Number.isFinite(maxAttr) ? maxAttr : 0,
        element: ta
      });
    }

    // ---------- 验证码 ----------
    const captchaInput =
      document.querySelector('input[name="adminValidateCode"]') ||
      document.querySelector('input[name*="alidateCode"]') ||
      document.querySelector('input[id*="alidateCode"]');

    if (ratingGroups.length === 0 && choiceGroups.length === 0 && textareas.length === 0) {
      warnings.push('页面上没有找到任何题目，可能还没进入评估表单。');
    }
    if (ratingGroups.length === 0) {
      warnings.push('未识别出评分题，页面结构可能已变化，请用「导出解析结果」反馈。');
    }
    const unlabeled = textareas.filter(function (t) {
      return !t.label;
    });
    if (unlabeled.length > 0) {
      warnings.push(
        '有 ' + unlabeled.length + ' 道主观题没抓到题干，AI 只能按顺序盲填，建议手动检查。'
      );
    }

    return {
      pageType: pageType,
      url: location.href,
      title: document.title,
      course: extractCourseInfo(),
      ratingGroups: ratingGroups,
      choiceGroups: choiceGroups,
      textareas: textareas,
      captcha: captchaInput,
      warnings: warnings,
      skipped: skipped
    };
  }

  /** 这一页是不是「已经进入评估表单」——面板只在这种情况下出现 */
  function hasQuestions(scan) {
    if (!scan) return false;
    if (scan.pageType !== 'course' && scan.pageType !== 'teacher') return false;
    return scan.ratingGroups.length + scan.choiceGroups.length + scan.textareas.length > 0;
  }

  /** 导出可读的解析结果，用于反馈问题 */
  function exportDebug(scan) {
    return {
      url: scan.url,
      title: scan.title,
      pageType: scan.pageType,
      course: scan.course,
      counts: {
        rating: scan.ratingGroups.length,
        choice: scan.choiceGroups.length,
        textarea: scan.textareas.length
      },
      ratingGroups: scan.ratingGroups.map(function (g) {
        return {
          name: g.name,
          label: g.label,
          scoreSource: g.scoreSource,
          selectedIndex: g.selectedIndex,
          options: g.options.map(function (o) {
            return { value: o.value, text: o.text, score: o.score };
          })
        };
      }),
      choiceGroups: scan.choiceGroups.map(function (g) {
        return {
          name: g.name,
          type: g.type,
          label: g.label,
          selectedIndex: g.selectedIndex,
          options: g.options.map(function (o) {
            return { value: o.value, text: o.text };
          })
        };
      }),
      textareas: scan.textareas.map(function (t) {
        return {
          id: t.id,
          label: t.label,
          value: t.value,
          minLength: t.minLength,
          maxLength: t.maxLength
        };
      }),
      hasCaptcha: !!scan.captcha,
      warnings: scan.warnings,
      skipped: scan.skipped
    };
  }

  NS.parse = {
    scanForm: scanForm,
    exportDebug: exportDebug,
    detectPageType: detectPageType,
    hasQuestions: hasQuestions,
    isVisible: isVisible,
    norm: norm
  };
})();
