/**
 * 填写与撤销。
 *
 * 关键点：不能直接赋 .checked / .value，那样前端框架的校验状态不会更新，
 * 提交时可能报「有题目未作答」。这里统一走真实事件：
 *   单选/复选 → element.click()
 *   文本域    → 原生 setter 赋值 + input / change 事件
 *
 * 暴露到 window.__ucasEval.fill
 */
(function () {
  'use strict';

  const NS = (window.__ucasEval = window.__ucasEval || {});

  /** 最近一次填写的快照，用于撤销 */
  let lastSnapshot = null;

  function isVisible(el) {
    if (!el) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    return true;
  }

  /** 选中一个单选/复选，优先走 click()，失败再退回 checked + 事件 */
  function checkInput(input) {
    if (!input) return false;
    if (input.checked && input.type === 'radio') {
      // 单选已经选中就无需再点，但仍派发一次 change 让校验感知
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    if (input.disabled) return false;
    try {
      input.click();
    } catch (e) {
      // 某些隐藏的 input 不接受 click，退回手动赋值
    }
    if (!input.checked) {
      input.checked = true;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      if (typeof input.onchange === 'function') {
        try {
          input.onchange({ target: input });
        } catch (e) {
          /* 忽略页面回调异常 */
        }
      }
    }
    return !!input.checked;
  }

  /** 给文本域赋值并派发事件 */
  function setTextarea(ta, text) {
    if (!ta) return false;
    if (ta.disabled || ta.readOnly) return false;
    const proto =
      ta instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    if (descriptor && descriptor.set) {
      descriptor.set.call(ta, text);
    } else {
      ta.value = text;
    }
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.dispatchEvent(new Event('change', { bubbles: true }));
    if (typeof ta.oninput === 'function') {
      try {
        ta.oninput({ target: ta });
      } catch (e) {
        /* 忽略 */
      }
    }
    if (typeof ta.onchange === 'function') {
      try {
        ta.onchange({ target: ta });
      } catch (e) {
        /* 忽略 */
      }
    }
    return true;
  }

  /** 记录当前状态，供撤销使用 */
  function takeSnapshot(scan) {
    const snap = { radios: [], textareas: [] };
    scan.ratingGroups.concat(scan.choiceGroups).forEach(function (g) {
      g.options.forEach(function (o) {
        snap.radios.push({ input: o.input, checked: !!o.input.checked });
      });
    });
    scan.textareas.forEach(function (t) {
      snap.textareas.push({ element: t.element, value: t.element.value });
    });
    lastSnapshot = snap;
    return snap;
  }

  /**
   * 按档位挑选项下标。
   * level: 'bottom' | 'low' | 'mid' | 'high' | 'top'
   * 先按分值升序排好，再按档位取位置——这样不依赖选项在页面上的排列顺序。
   */
  function levelToIndex(group, level) {
    const scored = group.options.filter(function (o) {
      return typeof o.score === 'number';
    });
    if (scored.length === 0) return 0;
    const sorted = scored.slice().sort(function (a, b) {
      return a.score - b.score;
    });
    const n = sorted.length;
    let pos;
    if (level === 'bottom') pos = 0;
    else if (level === 'low') pos = 1;
    else if (level === 'mid') pos = Math.floor((n - 1) / 2);
    else if (level === 'high') pos = n - 2;
    else pos = n - 1;
    pos = Math.max(0, Math.min(n - 1, pos));
    return sorted[pos].index;
  }

  /**
   * 按旧版策略名挑选项下标（设置页的兜底选项仍然用它）。
   * strategy: 'highest' | 'second' | 'middle' | 'lowest'
   */
  function pickRatingIndex(group, strategy) {
    const map = { highest: 'top', second: 'high', middle: 'mid', lowest: 'bottom' };
    return levelToIndex(group, map[strategy] || 'top');
  }

  /**
   * 执行填写。
   * options: {
   *   ratingLevels,            // { 组名: 档位 }，由态度 + 策略算出来，优先用它
   *   ratingStrategy,          // 兜底：highest | second | middle | lowest
   *   choiceStrategy,          // first | none（面板里没选时的兜底）
   *   choices,                 // { 组名: [选项下标...] }，面板里用户自己勾的
   *   answers: { textareaId: text },
   *   fillRating, fillChoice, fillText
   * }
   * 返回统计结果。
   */
  function apply(scan, options) {
    const opts = options || {};
    const ratingLevels = opts.ratingLevels || null;
    const ratingStrategy = opts.ratingStrategy || 'highest';
    const choiceStrategy = opts.choiceStrategy || 'first';
    const choices = opts.choices || null;
    const answers = opts.answers || {};
    const doRating = opts.fillRating !== false;
    const doChoice = opts.fillChoice !== false;
    const doText = opts.fillText !== false;

    takeSnapshot(scan);

    const result = {
      ratingDone: 0,
      ratingSkipped: 0,
      ratingByLevel: {},
      choiceDone: 0,
      choiceSkipped: 0,
      textDone: 0,
      textSkipped: 0,
      failed: []
    };

    if (doRating) {
      scan.ratingGroups.forEach(function (g) {
        const level =
          ratingLevels && Object.prototype.hasOwnProperty.call(ratingLevels, g.name)
            ? ratingLevels[g.name]
            : null;
        const idx = level ? levelToIndex(g, level) : pickRatingIndex(g, ratingStrategy);
        const opt = g.options[idx];
        if (!opt) {
          result.ratingSkipped++;
          return;
        }
        if (checkInput(opt.input)) {
          result.ratingDone++;
          const key = level || 'fallback';
          result.ratingByLevel[key] = (result.ratingByLevel[key] || 0) + 1;
        } else {
          result.ratingSkipped++;
          result.failed.push('评分题「' + (g.label || g.name) + '」');
        }
      });
    }

    scan.choiceGroups.forEach(function (g) {
      let indices = null;
      if (choices && Object.prototype.hasOwnProperty.call(choices, g.name)) {
        indices = choices[g.name];
      } else if (doChoice && choiceStrategy === 'first') {
        indices = [0];
      }
      if (!indices || !indices.length) {
        result.choiceSkipped++;
        return;
      }
      let any = false;
      indices.forEach(function (idx) {
        const opt = g.options[idx];
        if (!opt) return;
        if (checkInput(opt.input)) {
          result.choiceDone++;
          any = true;
        } else {
          result.failed.push('选择题「' + (g.label || g.name) + '」');
        }
      });
      if (!any) result.choiceSkipped++;
    });

    if (doText) {
      scan.textareas.forEach(function (t) {
        const text = answers[t.id];
        if (!text) {
          result.textSkipped++;
          return;
        }
        if (setTextarea(t.element, text)) result.textDone++;
        else {
          result.textSkipped++;
          result.failed.push('主观题「' + (t.label || t.id) + '」');
        }
      });
    }

    return result;
  }

  /** 撤销上一次填写 */
  function undo() {
    if (!lastSnapshot) return { ok: false, reason: '没有可撤销的操作' };
    lastSnapshot.radios.forEach(function (r) {
      if (r.checked) {
        if (!r.input.checked) checkInput(r.input);
      } else if (r.input.checked) {
        r.input.checked = false;
        r.input.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    lastSnapshot.textareas.forEach(function (t) {
      setTextarea(t.element, t.value);
    });
    lastSnapshot = null;
    return { ok: true };
  }

  /** 把光标移到验证码输入框 */
  function focusCaptcha(scan) {
    const el = scan && scan.captcha;
    if (!el) return false;
    if (!isVisible(el)) return false;
    try {
      el.focus();
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    } catch (e) {
      return false;
    }
    return true;
  }

  NS.fill = {
    apply: apply,
    undo: undo,
    focusCaptcha: focusCaptcha,
    checkInput: checkInput,
    setTextarea: setTextarea,
    pickRatingIndex: pickRatingIndex,
    levelToIndex: levelToIndex
  };
})();
