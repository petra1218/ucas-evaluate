/**
 * 填写与撤销。
 *
 * 关键点：不能直接赋 .checked / .value，那样前端框架的校验状态不会更新，
 * 提交时可能报「有题目未作答」。这里统一走真实事件：
 *   单选/复选 → element.click()
 *   文本域    → 原生 setter 赋值 + input / change 事件
 *
 * 填写全程不动滚动位置：填完页面还停在原地，不会被带到下面去。
 *
 * 暴露到 window.__ucasEval.fill
 */
(function () {
  'use strict';

  const NS = (window.__ucasEval = window.__ucasEval || {});

  /** 档位从低到高，用于「不低于某档」的保底 */
  const LEVELS = ['bottom', 'low', 'mid', 'high', 'top'];

  /** 最近一次填写的快照，用于撤销 */
  let lastSnapshot = null;

  function isVisible(el) {
    if (!el) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    return true;
  }

  /**
   * 记下当前滚动位置，fn 跑完再还原。
   * 页面自己的脚本（校验、聚焦第一个错误项等）可能会把视口带到下面去，
   * 这里统一按回去，填完用户还停在原处。
   */
  function keepScroll(fn) {
    const se = document.scrollingElement || document.documentElement;
    const win = { x: window.scrollX || window.pageXOffset || 0, y: window.scrollY || window.pageYOffset || 0 };
    const doc = { top: se ? se.scrollTop : 0, left: se ? se.scrollLeft : 0 };

    const restore = function () {
      try {
        window.scrollTo(win.x, win.y);
      } catch (e) {
        /* 忽略 */
      }
      if (se) {
        se.scrollTop = doc.top;
        se.scrollLeft = doc.left;
      }
    };

    let out;
    try {
      out = fn();
    } finally {
      restore();
      // 页面脚本可能异步再滚一次，下一帧再按回去
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(restore);
        setTimeout(restore, 60);
      }
    }
    return out;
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
   * 「一般」这一档在语义上等同「符合 / 满意」：
   * 算出来是中间档时，不选「一般」，直接选「符合 / 满意」。
   * 这里按文案认，不靠位置——量表换了文案也不会错。
   */
  function isPositiveTier(text) {
    const t = String(text || '');
    if (!t) return false;
    if (!/符合|满意/.test(t)) return false;
    // 「非常符合」「较不符合」「不符合」都不是「符合 / 满意」这一档
    return !/非常|较不|不太|很不|不符合|不满意/.test(t);
  }

  /**
   * 按档位挑选项下标。
   * level: 'bottom' | 'low' | 'mid' | 'high' | 'top'
   * 先按分值升序排好，再按档位取位置——这样不依赖选项在页面上的排列顺序。
   * 中间档例外：优先按文案找「符合 / 满意」，找不到才退回位置法。
   */
  function levelToIndex(group, level) {
    const scored = group.options.filter(function (o) {
      return typeof o.score === 'number';
    });
    if (scored.length === 0) return 0;

    if (level === 'mid') {
      const positive = scored.filter(function (o) {
        return isPositiveTier(o.text);
      });
      if (positive.length) {
        // 有多个「符合 / 满意」时取分值最高的那个
        let best = positive[0];
        positive.forEach(function (o) {
          if (o.score > best.score) best = o;
        });
        return best.index;
      }
    }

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

  /** 保底档：低于 minLevel 的一律抬到 minLevel，尽量不选低分 */
  function clampLevel(level, minLevel) {
    const i = LEVELS.indexOf(level);
    const m = LEVELS.indexOf(minLevel);
    if (i < 0 || m < 0) return level;
    return LEVELS[Math.max(i, m)];
  }

  /**
   * 按旧版策略名挑选项下标（设置页的兜底选项仍然用它）。
   * strategy: 'highest' | 'second' | 'middle' | 'lowest'
   */
  function pickRatingIndex(group, strategy, minLevel) {
    const map = { highest: 'top', second: 'high', middle: 'mid', lowest: 'bottom' };
    return levelToIndex(group, clampLevel(map[strategy] || 'top', minLevel));
  }

  /**
   * 兜底要替你勾选择题时挑哪一项：选项带分值就挑分最高的，否则挑第一项。
   * 宁可挑高分也不挑低分。
   */
  function bestChoiceIndex(group) {
    const scored = group.options.filter(function (o) {
      return typeof o.score === 'number';
    });
    if (!scored.length) return 0;
    let best = scored[0];
    scored.forEach(function (o) {
      if (o.score > best.score) best = o;
    });
    return best.index;
  }

  /**
   * 选择题没带分值时挑哪一项：跳过明显负面的选项（否 / 不 / 没有 / 差 …），
   * 取第一个不带负面词的；全都带就退回第一项。尽量不选低分。
   */
  const NEGATIVE_WORDS = [
    '不', '否', '没', '无', '差', '很少', '从不', '困难', '压力', '缺乏', '不足', '难以', '陈旧'
  ];

  function looksNegative(text) {
    const t = String(text || '');
    for (let i = 0; i < NEGATIVE_WORDS.length; i++) {
      if (t.indexOf(NEGATIVE_WORDS[i]) >= 0) return true;
    }
    return false;
  }

  /** 选择题该勾哪些下标：{ indices, reason } */
  function choiceIndices(group, strategy, multiPick) {
    const mode = strategy === 'first' ? 'best' : strategy || 'best';
    if (mode === 'none') return { indices: [], reason: 'none' };

    // 多选题勾几项：默认 3 项，单选题固定 1 项
    const want =
      group.type === 'checkbox'
        ? Math.max(1, Math.min(group.options.length, Number(multiPick) || 3))
        : 1;

    const scored = group.options.filter(function (o) {
      return typeof o.score === 'number';
    });
    if (scored.length) {
      // 有分值：从高分往低勾
      const byScore = scored.slice().sort(function (a, b) {
        return b.score - a.score;
      });
      return { indices: byScore.slice(0, want).map(function (o) { return o.index; }), reason: 'score' };
    }

    const positive = group.options.filter(function (o) {
      return o.text && !looksNegative(o.text);
    });
    if (positive.length) {
      return { indices: positive.slice(0, want).map(function (o) { return o.index; }), reason: 'text' };
    }
    return { indices: group.options.slice(0, want).map(function (o) { return o.index; }), reason: 'fallback' };
  }

  /**
   * 执行填写。
   * options: {
   *   ratingLevels,            // { 组名: 档位 }，由态度 + 策略算出来，优先用它
   *   ratingStrategy,          // 兜底：highest | second | middle | lowest
   *   minLevel,                // 保底档，低于它的一律抬上来（尽量不选低分）
   *   choiceStrategy,          // best | none（默认 best：一键填写连选择题一起勾）
   *   multiPick,               // 多选题勾几项，默认 3（单选题固定 1）
   *   choices,                 // { 组名: [选项下标...] }，一般为空
   *   answers: { textareaId: text },
   *   fillRating, fillChoice, fillText
   * }
   * 返回统计结果。
   */
  function apply(scan, options) {
    const opts = options || {};
    const ratingLevels = opts.ratingLevels || null;
    const ratingStrategy = opts.ratingStrategy || 'highest';
    const minLevel = opts.minLevel || null;
    const choiceStrategy = opts.choiceStrategy || 'best';
    const multiPick = opts.multiPick || 3;
    const choices = opts.choices || null;
    const answers = opts.answers || {};
    const doRating = opts.fillRating !== false;
    const doChoice = opts.fillChoice !== false;
    const doText = opts.fillText !== false;

    return keepScroll(function () {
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
          const raw =
            ratingLevels && Object.prototype.hasOwnProperty.call(ratingLevels, g.name)
              ? ratingLevels[g.name]
              : null;
          const level = raw ? clampLevel(raw, minLevel) : null;
          const idx = level ? levelToIndex(g, level) : pickRatingIndex(g, ratingStrategy, minLevel);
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
        } else if (doChoice) {
          indices = choiceIndices(g, choiceStrategy, multiPick).indices;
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
            result.choicePicked = (result.choicePicked || 0) + 1;
            any = true;
          } else {
            result.failed.push('选择题「' + (g.label || g.name) + '」');
          }
        });
        // choiceDone 按「题」计数：多选题勾了 3 项也只算 1 道
        if (any) result.choiceDone++;
        else result.choiceSkipped++;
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
    });
  }

  /** 撤销上一次填写 */
  function undo() {
    if (!lastSnapshot) return { ok: false, reason: '没有可撤销的操作' };
    return keepScroll(function () {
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
    });
  }

  /** 把光标移到验证码输入框（不滚动页面） */
  function focusCaptcha(scan) {
    const el = scan && scan.captcha;
    if (!el) return false;
    if (!isVisible(el)) return false;
    try {
      el.focus({ preventScroll: true });
    } catch (e) {
      try {
        el.focus();
      } catch (e2) {
        return false;
      }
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
    levelToIndex: levelToIndex,
    clampLevel: clampLevel,
    bestChoiceIndex: bestChoiceIndex,
    choiceIndices: choiceIndices,
    isPositiveTier: isPositiveTier,
    looksNegative: looksNegative,
    keepScroll: keepScroll
  };
})();
