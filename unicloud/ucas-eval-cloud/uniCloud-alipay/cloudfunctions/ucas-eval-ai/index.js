'use strict';

/**
 * UCAS 课程评估 · AI 评语生成云函数
 *
 * 部署方式：uniCloud 支付宝云服务空间，开启「URL 化」后由浏览器插件通过 HTTP 调用。
 *
 * 必需环境变量（在 uniCloud 控制台 → 云函数 → 详情 → 环境变量 中配置）：
 *   DEEPSEEK_API_KEY   DeepSeek 平台 API Key
 *   ACCESS_TOKEN       插件调用凭证，任意随机字符串；不配则函数拒绝所有请求
 *
 * 可选环境变量：
 *   DEEPSEEK_BASE_URL  默认 https://api.deepseek.com
 *   DEEPSEEK_MODEL     默认 deepseek-chat
 *
 * 请求（POST，请求体为 JSON 字符串）：
 *   浏览器插件发的是 content-type: text/plain 的「简单请求」，不带自定义请求头，
 *   因为部分网关会吞掉 OPTIONS 预检（返回 200 但不带 CORS 头），一旦触发预检请求就发不出去。
 *   凭证放在请求体的 token 字段；x-eval-token 请求头仅作兼容保留。
 *
 *   1) 拉评分策略（不需要凭证，公开只读）：
 *      { "action": "policy" }
 *      → { "ok": true, "policy": { ... } }
 *      态度档位、题目分类关键词、反向题关键词都在这里，改策略不用重发插件。
 *
 *   2) 生成评语（需要凭证）：
 *      {
 *        "token": "与 ACCESS_TOKEN 一致",
 *        "course": { "name": "课程名", "teacher": "教师名", "code": "课程编号", "dept": "所属院系" },
 *        "pageType": "course" | "teacher",
 *        "attitude": "both_like" | "course_like" | "teacher_like" | "both_soso",
 *        "questions": [ { "id": 1, "label": "题干文本" } ],
 *        "extra": "用户补充的真实感受，可为空",
 *        "hours": "每周真实投入小时数，可为空"
 *      }
 *      → { "ok": true, "answers": [ { "id": 1, "text": "评语" } ], "retried": false, "warnings": [] }
 *      → { "ok": false, "error": "原因" }
 *
 * 评语会先自检一遍（是否写成可以套到任何课上的空话、有没有提到老师、问时间的题有没有用上真实数字），
 * 没过就带着具体原因让模型重写一次，最多一次重试。
 */

const https = require('https');
const { URL } = require('url');

const DEFAULT_BASE_URL = 'https://api.deepseek.com';
const DEFAULT_MODEL = 'deepseek-chat';
const REQUEST_TIMEOUT_MS = 55000;

// 态度档位 → 交给模型执行的写作目标（课程评估页）
const ATTITUDE_GOALS = {
  both_like: {
    label: '课程和教师都满意',
    goal: '整体持肯定态度。课程内容与教师授课都给予正面评价，语气真诚、不浮夸，可指出一个具体的优点。'
  },
  course_like: {
    label: '课程满意，教师一般',
    goal: '课程内容给予正面评价；教师授课方面保持中性，措辞客气但不做具体表扬，不出现负面指责。'
  },
  teacher_like: {
    label: '课程一般，教师满意',
    goal: '教师授课给予正面评价；课程内容方面保持中性，措辞客气，不出现负面指责。'
  },
  both_soso: {
    label: '都不太满意',
    goal: '整体持保留态度。语气克制、客观、就事论事，用"希望增加""建议加强"这类建设性表述提出改进期望，不使用情绪化或攻击性措辞。'
  }
};

// 教师评估页只有一个评价对象，四档态度降维成「对这位老师的满意度」
const TEACHER_GOALS = {
  both_like: {
    label: '对老师很满意',
    goal: '对这位老师的授课整体持肯定态度，语气真诚、不浮夸，可指出一个具体的教学优点。'
  },
  teacher_like: {
    label: '对老师比较满意',
    goal: '对这位老师的授课持正面但略有保留的态度，优点为主，可以带一句温和的期望，不出现负面指责。'
  },
  course_like: {
    label: '对老师评价一般',
    goal: '对这位老师的授课保持中性，措辞客气但不做具体表扬，不出现负面指责。'
  },
  both_soso: {
    label: '对老师不太满意',
    goal: '对这位老师的授课持保留态度。语气克制、客观、就事论事，用"希望增加""建议加强"这类建设性表述提出改进期望，不使用情绪化或攻击性措辞。'
  }
};

/**
 * 评分策略：插件面板里的态度档位 + 每道评分题选哪一档。
 *
 * 这是「最容易变」的部分，放在云端：学校换问卷、题目措辞变了、
 * 想调褒贬尺度，都只改这里，用户的插件不用重装。
 * 插件里有一份同构的内置默认值（extension/src/lib/policy.js），云端不可用时兜底。
 *
 * 档位取值：bottom | low | mid | high | top（从低到高）
 */
const POLICY = {
  version: '2026-12-28.1',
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
  // 题干命中 → 算教师题
  teacherKeywords: [
    '教师', '老师', '授课', '讲授', '讲解', '答疑', '辅导', '批改', '板书',
    '教态', '表达', '普通话', '言行', '师德', '教学态度', '课堂管理', '互动', '反馈'
  ],
  // 题干命中 → 算课程题
  courseKeywords: [
    '课程', '本课程', '这门课', '该课', '教学内容', '教材', '参考书', '大纲',
    '作业', '考试', '测验', '难度', '任务量', '进度', '前沿', '内容',
    '培养方案', '学科', '专业', '实验', '论文', '报告', '阅读资料',
    '调停课', '替讲', '节次', '组织', '安排'
  ],
  // 题干命中 → 反向题，档位取反（例如「竞争压力较大」：同意其实是差评）
  reverseKeywords: [
    '压力较大', '竞争压力', '不足', '缺乏', '不够', '拖堂', '照本宣科',
    '陈旧', '滞后', '过多', '过少', '不合理', '不合适', '不清晰', '混乱',
    '难以', '困难', '负担'
  ]
};

const OUTPUT_RULES = [
  '',
  '输出格式：只输出一个 JSON 对象，不要包裹 markdown 代码块，格式为',
  '{"answers":[{"id":1,"text":"评语"}]}',
  '其中 id 必须与输入问题清单中的 id 一一对应，不多不少。'
].join('\n');

const COMMON_RULES = [
  '1. 每条评语 30 到 80 个汉字，只写正文，不要写"答："、序号、标题或引号。',
  '2. 口语化、像学生真实作答，避免"综上所述""总体而言"这类书面套话，避免营销腔。',
  '3. 可以基于课程名称和所属院系推断这门课的学科性质、典型教学方式、常见难点，并写进评语里；',
  '   但不要编造精确的事实（具体课时数、作业次数、考试形式、教材名称、老师说过的话）。',
  '4. 严格遵守给定的态度目标，不要超出该态度的褒贬范围。',
  '5. 不要提及"人工智能""模型""生成"等字样。'
];

/** 课程评估页：主体是这门课，老师只是点缀 */
const SYSTEM_PROMPT_COURSE = [
  '你是一名中国科学院大学的研究生，正在填写学校选课系统的课程评估问卷。',
  '你的任务是根据给定的课程信息、态度目标和问题清单，为每一个问题写一条中文评语。',
  '',
  '【最重要的一条】',
  '每条评语必须扣住这门课本身：要么提到课程名称里的学科要素，要么提到该学科的具体概念、',
  '题型、训练方式或常见痛点。写完自检：如果这句话换成任何一门别的课也成立，就重写。',
  '禁止出现"课程内容丰富""老师讲解清晰""收获很大"这类可以套用到任何课程的空话。',
  '',
  '写作要求：',
  COMMON_RULES.join('\n'),
  '6. 涉及教师时用"X老师"称呼（X 是给定的教师姓氏），至少在一条评语里自然地提到一次；',
  '   教师信息为"未提供"时，不要编造任何姓氏，只写"老师"。',
  '7. 题干问的是数量（如"多少小时"）时，给一个合理的估计区间并用"大约/约"表述，',
  '   不要写精确数字，也不要回避成"投入了较多时间"这种答非所问；如果给了真实数字就直接用它。',
  OUTPUT_RULES
].join('\n');

/** 教师评估页：主体是这位老师，课程退成背景 */
const SYSTEM_PROMPT_TEACHER = [
  '你是一名中国科学院大学的研究生，正在填写学校选课系统的教师评估问卷。',
  '你的任务是根据给定的教师信息、课程背景、态度目标和问题清单，为每一个问题写一条中文评语。',
  '',
  '【最重要的一条】',
  '每条评语必须扣住这位老师的教学：写的是"X老师在讲某类问题时…"这种能看出是谁、',
  '教的是哪门课的具体句子，而不是"老师很负责""讲得很清楚"这类套到谁身上都成立的话。',
  '写完自检：如果这句话换成另一位老师也成立，就重写。',
  '',
  '写作要求：',
  COMMON_RULES.join('\n'),
  '6. 每一条涉及教师的评语都用"X老师"称呼（X 是给定的教师姓氏），不要只写"老师"；',
  '   教师信息为"未提供"时，不要编造任何姓氏，只写"老师"。',
  '7. 可以描述教学方式、课堂组织、讲解思路、反馈方式这类"怎么教"的内容，',
  '   但不要编造老师说过的话、用过什么具体材料、发生在某节课上的具体事件。',
  OUTPUT_RULES
].join('\n');

/** 命中即视为空话的短语，用来在返回前自检 */
const GENERIC_PHRASES = [
  '内容丰富', '讲解清晰', '讲得很清楚', '收获很大', '受益良多', '受益匪浅',
  '总体不错', '老师很负责', '认真负责', '课程很好', '讲解详细',
  '受益很多', '学到很多'
];

/** 复姓优先，避免把「欧阳」截成「欧」 */
const COMPOUND_SURNAMES = [
  '欧阳', '司马', '上官', '诸葛', '东方', '夏侯', '皇甫', '尉迟', '长孙',
  '慕容', '宇文', '司徒', '司空', '轩辕', '令狐', '钟离', '仲孙', '鲜于', '公孙'
];

/**
 * 把页面上的教师名归一化成称呼。
 * 「于华等」→ 于老师；「张三、李四」→ 张老师、李老师；「王建国（主讲）」→ 王老师。
 * 抓不到就返回空串，提示词里会明确禁止编造姓氏。
 */
function teacherCallOf(raw) {
  let s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  s = s.replace(/[（(][^）)]*[）)]/g, '');
  s = s.replace(/(等|等人|等老师|等教师)$/, '');
  s = s.replace(/(老师|教师|教授|副教授|讲师|研究员)$/, '');
  const parts = s.split(/[、,，/／;；\s]+/).filter(Boolean);
  const surnames = [];
  parts.slice(0, 2).forEach(function (name) {
    const n = name.trim();
    if (!n) return;
    let surname = '';
    for (let i = 0; i < COMPOUND_SURNAMES.length; i++) {
      if (n.indexOf(COMPOUND_SURNAMES[i]) === 0) {
        surname = COMPOUND_SURNAMES[i];
        break;
      }
    }
    if (!surname) surname = n.charAt(0);
    if (surname && surnames.indexOf(surname) < 0) surnames.push(surname);
  });
  if (!surnames.length) return '';
  return surnames.join('、') + '老师';
}

/** 按题干类型派一个写作角度，避免 5 条评语长一个样 */
const ANGLE_RULES_COURSE = [
  {
    test: /最喜欢|优点|收获|印象最深|最满意/,
    hint: '写这门课最打动你的一个具体点（某个概念、某种训练、某类题目），不要泛泛说"内容丰富"'
  },
  {
    test: /改进|提高|不足|建议|希望|哪些方面/,
    hint: '提一个针对这门课学科特点的改进建议，指向具体环节，不要写"加强管理"这种放之四海皆准的话'
  },
  {
    test: /多少小时|小时|学时|花费|时间/,
    hint: '给一个合理的每周投入区间，并说明时间主要花在什么环节（课后练习、文献阅读、作业、实验等）'
  },
  {
    test: /兴趣|了解|之前|选课前/,
    hint: '写选课前对这门学科的真实预期，以及学完之后认知上有什么变化'
  },
  {
    test: /参与|出勤|回答|互动/,
    hint: '写课堂互动的具体形式（提问、讨论、汇报、实验操作等），结合这门课的授课方式'
  }
];

const ANGLE_RULES_TEACHER = [
  {
    test: /最喜欢|优点|收获|印象最深|最满意/,
    hint: '写这位老师教学上最打动你的一个具体做法（讲解思路、举例方式、反馈习惯），不要写"讲得很好"'
  },
  {
    test: /改进|提高|不足|建议|希望|哪些方面/,
    hint: '提一个针对这位老师教学环节的具体建议，指向怎么做，而不是笼统评价'
  },
  {
    test: /讲解|讲授|授课|讲课|教学|表达|板书|答疑|批改/,
    hint: '写这位老师讲某类具体内容时怎么处理（怎么引入、怎么举例、怎么收尾），不要写"讲得很清楚"'
  },
  {
    test: /兴趣|了解|之前|选课前/,
    hint: '写这门课之前对学科的预期，以及老师的教法如何改变了你的理解'
  },
  {
    test: /参与|出勤|回答|互动/,
    hint: '写这位老师组织的课堂互动形式（提问、讨论、汇报、实验指导等）以及你的实际参与'
  }
];

function angleFor(label, pageType) {
  const rules = pageType === 'teacher' ? ANGLE_RULES_TEACHER : ANGLE_RULES_COURSE;
  const text = String(label || '');
  for (let i = 0; i < rules.length; i++) {
    if (rules[i].test.test(text)) return rules[i].hint;
  }
  return '';
}

/** 简易 JSON 解析，容忍模型在 JSON 前后夹带文字 */
function parseModelJson(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/^﻿/, '')
    .replace(/```json/gi, '')
    .replace(/```/g, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch (e) {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch (e2) {
        return null;
      }
    }
    return null;
  }
}

function requestJson(urlStr, { method = 'POST', headers = {}, body = '', timeout = REQUEST_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    let urlObj;
    try {
      urlObj = new URL(urlStr);
    } catch (e) {
      return reject(new Error('接口地址不合法: ' + urlStr));
    }
    const payload = body ? Buffer.from(body, 'utf8') : null;
    const reqHeaders = Object.assign({}, headers);
    if (payload) {
      reqHeaders['Content-Length'] = payload.length;
    }
    const req = https.request(
      {
        protocol: urlObj.protocol,
        hostname: urlObj.hostname,
        port: urlObj.port || 443,
        path: urlObj.pathname + urlObj.search,
        method,
        headers: reqHeaders
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ statusCode: res.statusCode, text });
        });
      }
    );
    req.setTimeout(timeout, () => {
      req.destroy(new Error('请求超时'));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/** 读取请求体，兼容 URL 化集成请求与本地调试直接传参 */
function readPayload(event) {
  if (!event || typeof event !== 'object') return {};
  if (typeof event.body === 'string' && event.body.length > 0) {
    let body = event.body;
    if (event.isBase64Encoded) {
      try {
        body = Buffer.from(body, 'base64').toString('utf8');
      } catch (e) {
        // 保持原样，交给 JSON.parse 报错
      }
    }
    try {
      return JSON.parse(body);
    } catch (e) {
      return {};
    }
  }
  if (event.body && typeof event.body === 'object') return event.body;
  if (event.queryStringParameters && typeof event.queryStringParameters === 'object') {
    return event.queryStringParameters;
  }
  return event;
}

/** 统一返回，带 CORS 头（插件页面与云函数不同源） */
function respond(statusCode, data) {
  return {
    mpserverlessComposedResponse: true,
    isBase64Encoded: false,
    statusCode,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': 'content-type, x-eval-token',
      'access-control-max-age': '86400'
    },
    body: JSON.stringify(data)
  };
}

function normalizeQuestions(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  list.forEach((q, i) => {
    if (!q || typeof q !== 'object') return;
    let id = q.id;
    if (typeof id === 'string' && /^\d+$/.test(id)) id = Number(id);
    if (typeof id !== 'number' || !Number.isFinite(id)) id = i + 1;
    if (seen.has(id)) return;
    const label = String(q.label == null ? '' : q.label).replace(/\s+/g, ' ').trim();
    if (!label) return;
    seen.add(id);
    out.push({ id, label: label.slice(0, 300) });
  });
  return out.slice(0, 20);
}

function buildUserPrompt({ course, attitude, questions, extra, pageType, hours, teacherCall }) {
  const isTeacher = pageType === 'teacher';
  const lines = [];
  lines.push('【课程信息】');
  lines.push('课程名称：' + (course.name || '未提供'));
  if (course.dept) lines.push('所属院系：' + course.dept);
  if (course.code) lines.push('课程编号：' + course.code);
  lines.push('授课教师：' + (teacherCall || '未提供'));
  if (course.teacher && course.teacher !== teacherCall) {
    lines.push('教师姓名原文：' + course.teacher);
  }
  lines.push('');
  lines.push(
    isTeacher
      ? '请先在心里判断：这位老师教的是什么学科、这类课通常怎么教、学生常见的难点是什么，再据此写评语。'
      : '请先在心里判断：这门课属于什么学科、这类课通常怎么教、学生常见的难点是什么，再据此写评语。'
  );
  lines.push('');
  lines.push('【态度目标】' + attitude.label);
  lines.push(attitude.goal);
  if (hours) {
    lines.push('');
    lines.push('【真实数据】学生每周在这门课上实际投入约 ' + hours + ' 小时。');
    lines.push('问到投入时间的题目必须用这个数字，不要另行估计。');
  }
  if (extra) {
    lines.push('');
    lines.push('【补充说明（学生真实感受，优先参考）】');
    lines.push(String(extra).slice(0, 800));
  }
  lines.push('');
  lines.push('【问题清单】');
  questions.forEach((q) => {
    lines.push('id=' + q.id + '：' + q.label);
    const hint = angleFor(q.label, pageType);
    if (hint) lines.push('  写作角度：' + hint);
  });
  lines.push('');
  lines.push('请为上述每一个 id 输出一条评语，严格按 JSON 格式返回。');
  return lines.join('\n');
}

/** 调一次模型，返回 { ok, content } 或 { ok: false, error } */
async function callModel({ baseUrl, apiKey, model, messages }) {
  let upstream;
  try {
    upstream = await requestJson(baseUrl + '/chat/completions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + apiKey
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.9,
        max_tokens: 1600,
        stream: false
      })
    });
  } catch (e) {
    return { ok: false, error: '调用模型失败：' + (e && e.message ? e.message : String(e)) };
  }

  if (upstream.statusCode !== 200) {
    let detail = upstream.text.slice(0, 300);
    try {
      const parsed = JSON.parse(upstream.text);
      if (parsed && parsed.error && parsed.error.message) detail = parsed.error.message;
    } catch (e) {
      // 保留原文片段
    }
    return { ok: false, error: '模型接口返回 ' + upstream.statusCode + '：' + detail };
  }

  try {
    const data = JSON.parse(upstream.text);
    const choice = data && data.choices && data.choices[0];
    const content = choice && choice.message && choice.message.content ? String(choice.message.content) : '';
    return { ok: true, content };
  } catch (e) {
    return { ok: false, error: '模型响应不是合法 JSON' };
  }
}

/** 把模型输出整理成 { id, text } 列表 */
function collectAnswers(content, questions) {
  const parsed = parseModelJson(content);
  const rawAnswers = parsed && Array.isArray(parsed.answers) ? parsed.answers : [];
  const byId = new Map();
  rawAnswers.forEach((a) => {
    if (!a || typeof a !== 'object') return;
    let id = a.id;
    if (typeof id === 'string' && /^\d+$/.test(id)) id = Number(id);
    if (typeof id !== 'number') return;
    const text = String(a.text == null ? '' : a.text)
      .replace(/\s+/g, ' ')
      .replace(/^["'「『]+|["'」』]+$/g, '')
      .trim();
    if (text) byId.set(id, text.slice(0, 300));
  });
  return questions.map((q) => ({ id: q.id, text: byId.get(q.id) || '' }));
}

/**
 * 返回前自检：评语是不是又写成了可以套到任何课上的空话。
 * 返回问题列表，空数组表示通过。命中问题会带着原因让模型重写一次。
 */
function checkAnswers(answers, { pageType, teacherCall, hours, questions }) {
  const texts = answers.filter((a) => a.text).map((a) => a.text);
  if (!texts.length) return ['没有返回任何评语'];

  const problems = [];

  const shortCount = texts.filter((t) => Array.from(t).length < 15).length;
  if (shortCount) problems.push('有 ' + shortCount + ' 条评语少于 15 字');

  const generic = [];
  GENERIC_PHRASES.forEach((p) => {
    if (texts.some((t) => t.indexOf(p) >= 0)) generic.push(p);
  });
  if (generic.length) {
    problems.push('出现了套话「' + generic.join('」「') + '」，请换成扣住这门课的具体内容');
  }

  if (teacherCall) {
    const surnames = teacherCall.replace(/老师$/, '').split('、').filter(Boolean);
    const mentions = (t) => surnames.some((s) => t.indexOf(s) >= 0);
    const mentioned = texts.filter(mentions).length;
    if (!mentioned) {
      problems.push('所有评语都没有提到「' + teacherCall + '」');
    } else if (pageType === 'teacher' && mentioned < texts.length) {
      problems.push('有 ' + (texts.length - mentioned) + ' 条评语没有用「' + teacherCall + '」称呼');
    }
  }

  if (hours) {
    const asksTime = (questions || []).some((q) => /多少小时|小时|学时|花费/.test(String(q.label || '')));
    if (asksTime && !texts.some((t) => t.indexOf(hours) >= 0)) {
      problems.push('问投入时间的题目没有用上真实数字 ' + hours + ' 小时');
    }
  }

  return problems;
}

exports.main = async (event) => {
  const httpMethod = event && event.httpMethod ? String(event.httpMethod).toUpperCase() : '';

  // 浏览器跨域预检
  if (httpMethod === 'OPTIONS') {
    return respond(204, { ok: true });
  }

  const payload = readPayload(event);

  // 拉评分策略：公开只读，不需要凭证，也不消耗 DeepSeek 额度
  if (String(payload.action || '') === 'policy') {
    return respond(200, { ok: true, policy: POLICY, policyVersion: POLICY.version });
  }

  const apiKey = process.env.DEEPSEEK_API_KEY;
  const accessToken = process.env.ACCESS_TOKEN;
  if (!apiKey) {
    return respond(500, { ok: false, error: '云函数未配置 DEEPSEEK_API_KEY 环境变量' });
  }
  if (!accessToken) {
    return respond(500, { ok: false, error: '云函数未配置 ACCESS_TOKEN 环境变量，拒绝服务' });
  }

  const headerToken =
    event && event.headers
      ? event.headers['x-eval-token'] || event.headers['X-Eval-Token'] || ''
      : '';
  const token = String(payload.token || headerToken || '');
  if (token !== accessToken) {
    return respond(401, { ok: false, error: '访问凭证不正确' });
  }

  const course = payload.course && typeof payload.course === 'object' ? payload.course : {};
  const courseName = String(course.name == null ? '' : course.name).trim().slice(0, 120);
  const teacherName = String(course.teacher == null ? '' : course.teacher).trim().slice(0, 80);
  const courseCode = String(course.code == null ? '' : course.code).trim().slice(0, 60);
  const courseDept = String(course.dept == null ? '' : course.dept).trim().slice(0, 80);
  const teacherCall = teacherCallOf(teacherName);

  // 课程评估页 / 教师评估页用两套提示词与态度目标
  const pageType = String(payload.pageType || '') === 'teacher' ? 'teacher' : 'course';
  const goals = pageType === 'teacher' ? TEACHER_GOALS : ATTITUDE_GOALS;
  const attitudeKey = String(payload.attitude || 'both_like');
  const attitude = goals[attitudeKey] || goals.both_like;

  // 每周真实投入小时数（可选）
  const hoursRaw = String(payload.hours == null ? '' : payload.hours).trim();
  const hours = /^\d{1,2}(\.\d{1,2})?$/.test(hoursRaw) ? hoursRaw : '';

  const questions = normalizeQuestions(payload.questions);
  if (questions.length === 0) {
    return respond(400, { ok: false, error: '问题清单为空，无法生成评语' });
  }

  const baseUrl = (process.env.DEEPSEEK_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const model = process.env.DEEPSEEK_MODEL || DEFAULT_MODEL;

  const baseMessages = [
    { role: 'system', content: pageType === 'teacher' ? SYSTEM_PROMPT_TEACHER : SYSTEM_PROMPT_COURSE },
    {
      role: 'user',
      content: buildUserPrompt({
        course: { name: courseName, teacher: teacherName, code: courseCode, dept: courseDept },
        attitude,
        questions,
        extra: payload.extra,
        pageType,
        hours,
        teacherCall
      })
    }
  ];

  let messages = baseMessages;
  let content = '';
  let answers = [];
  let problems = [];
  let retried = false;

  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await callModel({ baseUrl, apiKey, model, messages });
    if (!r.ok) {
      return respond(502, { ok: false, error: r.error });
    }
    content = r.content;
    answers = collectAnswers(content, questions);
    problems = checkAnswers(answers, { pageType, teacherCall, hours, questions });
    if (!problems.length) break;
    if (attempt === 1) break;

    // 带具体失败原因让模型重写一次
    retried = true;
    messages = baseMessages.concat([
      { role: 'assistant', content: content.slice(0, 2000) },
      {
        role: 'user',
        content:
          '上一次输出有这些问题：' +
          problems.join('；') +
          '。请针对这些问题重写全部评语，仍然只输出 JSON，格式不变。'
      }
    ]);
  }

  const missing = answers.filter((a) => !a.text).map((a) => a.id);

  if (missing.length === answers.length) {
    return respond(502, {
      ok: false,
      error: '模型未返回可用评语',
      raw: content.slice(0, 300)
    });
  }

  return respond(200, {
    ok: true,
    model,
    attitude: attitudeKey,
    pageType,
    answers,
    missing,
    retried,
    warnings: problems
  });
};
