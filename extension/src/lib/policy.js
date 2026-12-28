/**
 * 评分策略：态度 → 每道评分题选哪一档。
 *
 * 为什么要单独一个文件：这一块是「最容易变」的东西——
 * 学校换问卷、题目措辞变了、你想调褒贬尺度，都只改这里的规则，
 * 而规则本身可以由云函数下发（见 background.js 的 GET_POLICY），
 * 这样改策略不用重新发插件版本。插件里这份只是兜底默认值。
 *
 * 规则形状（云函数返回的 policy 与此同构）：
 *   {
 *     version, notice, defaultAttitude, minLevel, multiPick,
 *     attitudes: [{ key, title, desc, course, teacher, other,   // 各档取值见 LEVELS
 *                   teacherTitle, teacherDesc, teacherPage }],   // 教师评估页用的文案与档位
 *     teacherKeywords: [...],   // 题干命中 → 算教师题
 *     courseKeywords: [...],    // 题干命中 → 算课程题
 *     reverseKeywords: [...]    // 题干命中 → 反向题，档位取反（如「竞争压力较大」）
 *   }
 *
 * minLevel 是「保底档」：算出来的档位再低也不低于它，默认 mid。
 * 也就是尽量不选低分——反向题取反后本来会落到最低档，有保底就停在中间档。
 * 中间档在页面上对应「符合 / 满意」那一项（不是「一般」）。
 *
 * multiPick 是多选题勾几项，默认 3（单选题固定 1 项）。
 *
 * 教师评估页（pageType === 'teacher'）只有一个评价对象，四档态度里的「课程」维度
 * 不存在，所以那一页改用 teacherTitle / teacherDesc 显示，档位取 teacherPage，
 * 不再按题干关键词分类（整页都是教师题）。
 *
 * 暴露到 window.__ucasEval.policy
 */
(function () {
  'use strict';

  const NS = (window.__ucasEval = window.__ucasEval || {});

  /** 档位，从低到高 */
  const LEVELS = ['bottom', 'low', 'mid', 'high', 'top'];

  const LEVEL_NAMES = {
    bottom: '最低档',
    low: '较低档',
    mid: '中间档（符合/满意）',
    high: '较高档',
    top: '最高档'
  };

  const DEFAULT_POLICY = {
    version: 'builtin-4',
    notice: '',
    defaultAttitude: 'both_like',
    // 保底档：算出来的档位再低也不低于它（尽量不选低分）
    minLevel: 'mid',
    // 多选题勾几项（单选题固定 1 项）
    multiPick: 3,
    attitudes: [
      {
        key: 'both_like',
        title: '课和老师都满意',
        desc: '评分全给最高档，评语整体正面',
        course: 'top',
        teacher: 'top',
        other: 'top',
        teacherTitle: '老师很满意',
        teacherDesc: '教师题给最高档，评语正面',
        teacherPage: 'top'
      },
      {
        key: 'course_like',
        title: '课满意，老师一般',
        desc: '课程题最高档，教师题给「符合/满意」',
        course: 'top',
        teacher: 'mid',
        other: 'high',
        teacherTitle: '老师一般',
        teacherDesc: '教师题给「符合/满意」，评语中性不贬',
        teacherPage: 'mid'
      },
      {
        key: 'teacher_like',
        title: '课一般，老师满意',
        desc: '教师题最高档，课程题给「符合/满意」',
        course: 'mid',
        teacher: 'top',
        other: 'high',
        teacherTitle: '老师比较满意',
        teacherDesc: '教师题给较高档，评语正面略保留',
        teacherPage: 'high'
      },
      {
        key: 'both_soso',
        title: '都不太满意',
        desc: '全部给「符合/满意」，评语只提建设性建议',
        course: 'mid',
        teacher: 'mid',
        other: 'mid',
        teacherTitle: '老师不太满意',
        teacherDesc: '教师题给「符合/满意」（保底），评语只提建设性建议',
        teacherPage: 'mid'
      }
    ],
    teacherKeywords: [
      '教师', '老师', '授课', '讲授', '讲解', '答疑', '辅导', '批改', '板书',
      '教态', '表达', '普通话', '言行', '师德', '教学态度', '课堂管理', '互动', '反馈'
    ],
    courseKeywords: [
      '课程', '本课程', '这门课', '该课', '教学内容', '教材', '参考书', '大纲',
      '作业', '考试', '测验', '难度', '任务量', '进度', '前沿', '内容',
      '培养方案', '学科', '专业', '实验', '论文', '报告', '阅读资料',
      '调停课', '替讲', '节次', '组织', '安排'
    ],
    reverseKeywords: [
      '压力较大', '竞争压力', '不足', '缺乏', '不够', '拖堂', '照本宣科',
      '陈旧', '滞后', '过多', '过少', '不合理', '不合适', '不清晰', '混乱',
      '难以', '困难', '负担'
    ]
  };

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function isLevel(v) {
    return LEVELS.indexOf(v) >= 0;
  }

  function cleanKeywords(list, fallback) {
    if (!Array.isArray(list)) return fallback.slice();
    const out = [];
    list.forEach(function (k) {
      const s = String(k == null ? '' : k).trim();
      if (s && out.indexOf(s) < 0) out.push(s);
    });
    return out.length ? out : fallback.slice();
  }

  /**
   * 把云端下发的 policy 合并到内置默认上。
   * 云端字段缺失或类型不对时逐项回落，绝不让坏数据把面板搞崩。
   */
  function normalize(remote) {
    const base = clone(DEFAULT_POLICY);
    if (!remote || typeof remote !== 'object') return base;

    if (typeof remote.version === 'string' && remote.version) base.version = remote.version.slice(0, 40);
    if (typeof remote.notice === 'string') base.notice = remote.notice.slice(0, 200);
    if (typeof remote.defaultAttitude === 'string' && remote.defaultAttitude) {
      base.defaultAttitude = remote.defaultAttitude.slice(0, 40);
    }
    if (isLevel(remote.minLevel)) base.minLevel = remote.minLevel;
    if (!isLevel(base.minLevel)) base.minLevel = DEFAULT_POLICY.minLevel;

    const pick = Number(remote.multiPick);
    if (Number.isFinite(pick) && pick >= 1 && pick <= 10) base.multiPick = Math.floor(pick);
    if (!Number.isFinite(Number(base.multiPick))) base.multiPick = DEFAULT_POLICY.multiPick;

    if (Array.isArray(remote.attitudes) && remote.attitudes.length) {
      const out = [];
      remote.attitudes.forEach(function (a) {
        if (!a || typeof a !== 'object') return;
        const key = String(a.key == null ? '' : a.key).trim();
        const title = String(a.title == null ? '' : a.title).trim();
        if (!key || !title) return;
        const fallback = DEFAULT_POLICY.attitudes.filter(function (d) {
          return d.key === key;
        })[0];
        const fb = fallback || {};
        out.push({
          key: key.slice(0, 40),
          title: title.slice(0, 40),
          desc: String(a.desc == null ? '' : a.desc).trim().slice(0, 80),
          course: isLevel(a.course) ? a.course : fb.course || 'top',
          teacher: isLevel(a.teacher) ? a.teacher : fb.teacher || 'top',
          other: isLevel(a.other) ? a.other : fb.other || 'top',
          // 教师评估页专用的文案与档位，云端没给就回落到内置值
          teacherTitle:
            String(a.teacherTitle == null ? '' : a.teacherTitle).trim().slice(0, 40) ||
            fb.teacherTitle ||
            title.slice(0, 40),
          teacherDesc:
            String(a.teacherDesc == null ? '' : a.teacherDesc).trim().slice(0, 80) ||
            fb.teacherDesc ||
            String(a.desc == null ? '' : a.desc).trim().slice(0, 80),
          teacherPage: isLevel(a.teacherPage) ? a.teacherPage : fb.teacherPage || 'top'
        });
      });
      if (out.length) base.attitudes = out;
    }

    base.teacherKeywords = cleanKeywords(remote.teacherKeywords, DEFAULT_POLICY.teacherKeywords);
    base.courseKeywords = cleanKeywords(remote.courseKeywords, DEFAULT_POLICY.courseKeywords);
    base.reverseKeywords = cleanKeywords(remote.reverseKeywords, DEFAULT_POLICY.reverseKeywords);

    // 默认态度必须存在，否则回落到第一个
    if (!base.attitudes.some(function (a) {
      return a.key === base.defaultAttitude;
    })) {
      base.defaultAttitude = base.attitudes[0].key;
    }
    return base;
  }

  function findAttitude(policy, key) {
    const list = (policy && policy.attitudes) || DEFAULT_POLICY.attitudes;
    for (let i = 0; i < list.length; i++) {
      if (list[i].key === key) return list[i];
    }
    return list[0];
  }

  function hits(label, keywords) {
    if (!label) return false;
    for (let i = 0; i < keywords.length; i++) {
      if (label.indexOf(keywords[i]) >= 0) return true;
    }
    return false;
  }

  /** 题干属于哪一类：teacher / course / other */
  function categoryOf(label, policy) {
    const p = policy || DEFAULT_POLICY;
    if (hits(label, p.teacherKeywords)) return 'teacher';
    if (hits(label, p.courseKeywords)) return 'course';
    return 'other';
  }

  /** 反向题：题干说的是「越差越好」或「同意即负面」，档位要取反 */
  function isReverse(label, policy) {
    const p = policy || DEFAULT_POLICY;
    return hits(label, p.reverseKeywords);
  }

  function invertLevel(level) {
    const i = LEVELS.indexOf(level);
    if (i < 0) return level;
    return LEVELS[LEVELS.length - 1 - i];
  }

  /** 保底档：低于 minLevel 的一律抬到 minLevel（尽量不选低分） */
  function clampLevel(level, minLevel) {
    const i = LEVELS.indexOf(level);
    const m = LEVELS.indexOf(minLevel);
    if (i < 0 || m < 0) return level;
    return LEVELS[Math.max(i, m)];
  }

  /** 教师评估页上四档态度的显示顺序（从最满意到最不满意） */
  const TEACHER_ORDER = { both_like: 0, teacher_like: 1, course_like: 2, both_soso: 3 };

  /**
   * 某道题在某个态度下该选哪一档。
   * pageType === 'teacher' 时整页只有一个评价对象，不按题干分类，直接取 teacherPage。
   */
  function levelFor(policy, attitudeKey, label, pageType) {
    const p = policy || DEFAULT_POLICY;
    const att = findAttitude(p, attitudeKey);
    let level;
    if (pageType === 'teacher') {
      level = isLevel(att.teacherPage) ? att.teacherPage : att.teacher || att.other || 'top';
    } else {
      const cat = categoryOf(label, p);
      level = att[cat] || att.other || 'top';
    }
    if (isReverse(label, p)) level = invertLevel(level);
    return clampLevel(level, p.minLevel);
  }

  /** 整页评分题的计划：{ 组名: 档位 } */
  function planFor(scan, policy, attitudeKey) {
    const plan = {};
    if (!scan || !scan.ratingGroups) return plan;
    const pageType = scan.pageType;
    scan.ratingGroups.forEach(function (g) {
      plan[g.name] = levelFor(policy, attitudeKey, g.label, pageType);
    });
    return plan;
  }

  /**
   * 某个态度在当前页面类型下的显示文案
   */
  function attitudeView(att, pageType) {
    if (!att) return { title: '', desc: '' };
    if (pageType === 'teacher') {
      return { title: att.teacherTitle || att.title, desc: att.teacherDesc || att.desc };
    }
    return { title: att.title, desc: att.desc };
  }

  /**
   * 把策略按页面类型转成面板能直接用的形状：教师页换成教师视角的文案与顺序。
   * 面板本身不区分页面类型，转换在这里做完再交给它。
   */
  function forPage(policy, pageType) {
    const p = policy || DEFAULT_POLICY;
    const list = (p.attitudes || DEFAULT_POLICY.attitudes).slice();
    if (pageType !== 'teacher') return p;

    const mapped = list
      .map(function (a) {
        const view = attitudeView(a, 'teacher');
        return Object.assign({}, a, { title: view.title, desc: view.desc });
      })
      .sort(function (a, b) {
        const oa = TEACHER_ORDER[a.key];
        const ob = TEACHER_ORDER[b.key];
        return (oa == null ? 9 : oa) - (ob == null ? 9 : ob);
      });
    return Object.assign({}, p, { attitudes: mapped });
  }

  /** 给面板看的一句话说明：当前态度下各类题各选哪档 */
  function describe(scan, policy, attitudeKey) {
    const p = policy || DEFAULT_POLICY;
    const att = findAttitude(p, attitudeKey);
    const pageType = scan && scan.pageType;
    const groups = scan && scan.ratingGroups ? scan.ratingGroups : [];
    const parts = [];

    if (pageType === 'teacher') {
      // 教师页不分类：所有评分题都按 teacherPage 那一档
      const lv = clampLevel(
        isLevel(att.teacherPage) ? att.teacherPage : att.teacher || 'top',
        p.minLevel
      );
      let reverse = 0;
      groups.forEach(function (g) {
        if (isReverse(g.label, p)) reverse++;
      });
      parts.push('教师题 ' + groups.length + ' 道 → ' + LEVEL_NAMES[lv]);
      if (reverse) parts.push('反向题 ' + reverse + ' 道自动取反');
    } else {
      const counts = { teacher: 0, course: 0, other: 0, reverse: 0 };
      groups.forEach(function (g) {
        counts[categoryOf(g.label, p)]++;
        if (isReverse(g.label, p)) counts.reverse++;
      });
      if (counts.course) parts.push('课程题 ' + counts.course + ' 道 → ' + LEVEL_NAMES[att.course]);
      if (counts.teacher) parts.push('教师题 ' + counts.teacher + ' 道 → ' + LEVEL_NAMES[att.teacher]);
      if (counts.other) parts.push('其它 ' + counts.other + ' 道 → ' + LEVEL_NAMES[att.other]);
      if (counts.reverse) parts.push('反向题 ' + counts.reverse + ' 道自动取反');
    }

    if (isLevel(p.minLevel) && p.minLevel !== 'bottom') {
      parts.push('不低于' + LEVEL_NAMES[p.minLevel]);
    }
    if (scan && scan.choiceGroups && scan.choiceGroups.length) {
      const multi = scan.choiceGroups.filter(function (g) {
        return g.type === 'checkbox';
      }).length;
      parts.push(
        '选择题 ' +
          scan.choiceGroups.length +
          ' 道' +
          (multi ? '（多选勾 ' + ((p && p.multiPick) || 3) + ' 项）' : '')
      );
    }
    return parts.join(' · ');
  }

  NS.policy = {
    LEVELS: LEVELS,
    LEVEL_NAMES: LEVEL_NAMES,
    DEFAULT_POLICY: DEFAULT_POLICY,
    normalize: normalize,
    findAttitude: findAttitude,
    categoryOf: categoryOf,
    isReverse: isReverse,
    invertLevel: invertLevel,
    clampLevel: clampLevel,
    levelFor: levelFor,
    planFor: planFor,
    attitudeView: attitudeView,
    forPage: forPage,
    describe: describe
  };
})();
