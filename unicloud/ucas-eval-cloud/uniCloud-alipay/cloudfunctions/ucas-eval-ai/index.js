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
 *        "course": { "name": "课程名", "teacher": "教师名" },
 *        "attitude": "both_like" | "course_like" | "teacher_like" | "both_soso",
 *        "questions": [ { "id": 1, "label": "题干文本" } ],
 *        "extra": "用户补充的真实感受，可为空"
 *      }
 *
 * 响应（application/json）：
 *   { "ok": true, "answers": [ { "id": 1, "text": "评语" } ] }
 *   { "ok": false, "error": "原因" }
 */

const https = require('https');
const { URL } = require('url');

const DEFAULT_BASE_URL = 'https://api.deepseek.com';
const DEFAULT_MODEL = 'deepseek-chat';
const REQUEST_TIMEOUT_MS = 55000;

// 态度档位 → 交给模型执行的写作目标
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
  version: '2026-12-26.3',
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
      other: 'top'
    },
    {
      key: 'course_like',
      title: '课满意，老师一般',
      desc: '课程题最高档，教师题给「符合/满意」',
      course: 'top',
      teacher: 'mid',
      other: 'high'
    },
    {
      key: 'teacher_like',
      title: '课一般，老师满意',
      desc: '教师题最高档，课程题给「符合/满意」',
      course: 'mid',
      teacher: 'top',
      other: 'high'
    },
    {
      key: 'both_soso',
      title: '都不太满意',
      desc: '全部给「符合/满意」，评语只提建设性建议',
      course: 'mid',
      teacher: 'mid',
      other: 'mid'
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

const SYSTEM_PROMPT = [
  '你是一名中国科学院大学的研究生，正在填写学校选课系统的课程评估问卷。',
  '你的任务是根据给定的课程信息、态度目标和问题清单，为每一个问题写一条中文评语。',
  '',
  '写作要求：',
  '1. 每条评语 30 到 80 个汉字，只写正文，不要写"答："、序号、标题或引号。',
  '2. 口语化、像学生真实作答，避免"综上所述""总体而言"这类书面套话，避免营销腔。',
  '3. 每条评语要贴合该问题的题干，问什么答什么；不同问题的评语不要互相重复。',
  '4. 严格遵守给定的态度目标，不要超出该态度的褒贬范围。',
  '5. 不要编造具体的课时数、作业量、考核方式等未提供的事实。',
  '6. 不要提及"人工智能""模型""生成"等字样。',
  '',
  '输出格式：只输出一个 JSON 对象，不要包裹 markdown 代码块，格式为',
  '{"answers":[{"id":1,"text":"评语"}]}',
  '其中 id 必须与输入问题清单中的 id 一一对应，不多不少。'
].join('\n');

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

function buildUserPrompt({ course, attitude, questions, extra }) {
  const lines = [];
  lines.push('【课程信息】');
  lines.push('课程名称：' + (course.name || '未提供'));
  lines.push('授课教师：' + (course.teacher || '未提供'));
  if (course.code) lines.push('课程编号：' + course.code);
  lines.push('');
  lines.push('【态度目标】' + attitude.label);
  lines.push(attitude.goal);
  if (extra) {
    lines.push('');
    lines.push('【补充说明（学生真实感受，优先参考）】');
    lines.push(String(extra).slice(0, 800));
  }
  lines.push('');
  lines.push('【问题清单】');
  questions.forEach((q) => {
    lines.push('id=' + q.id + '：' + q.label);
  });
  lines.push('');
  lines.push('请为上述每一个 id 输出一条评语，严格按 JSON 格式返回。');
  return lines.join('\n');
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

  const attitudeKey = String(payload.attitude || 'both_like');
  const attitude = ATTITUDE_GOALS[attitudeKey] || ATTITUDE_GOALS.both_like;

  const questions = normalizeQuestions(payload.questions);
  if (questions.length === 0) {
    return respond(400, { ok: false, error: '问题清单为空，无法生成评语' });
  }

  const baseUrl = (process.env.DEEPSEEK_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const model = process.env.DEEPSEEK_MODEL || DEFAULT_MODEL;

  const requestBody = {
    model,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      {
        role: 'user',
        content: buildUserPrompt({
          course: { name: courseName, teacher: teacherName, code: courseCode },
          attitude,
          questions,
          extra: payload.extra
        })
      }
    ],
    temperature: 0.7,
    max_tokens: 1200,
    stream: false
  };

  let upstream;
  try {
    upstream = await requestJson(baseUrl + '/chat/completions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + apiKey
      },
      body: JSON.stringify(requestBody)
    });
  } catch (e) {
    return respond(502, { ok: false, error: '调用模型失败：' + (e && e.message ? e.message : String(e)) });
  }

  if (upstream.statusCode !== 200) {
    let detail = upstream.text.slice(0, 300);
    try {
      const parsed = JSON.parse(upstream.text);
      if (parsed && parsed.error && parsed.error.message) detail = parsed.error.message;
    } catch (e) {
      // 保留原文片段
    }
    return respond(502, {
      ok: false,
      error: '模型接口返回 ' + upstream.statusCode + '：' + detail
    });
  }

  let content = '';
  try {
    const data = JSON.parse(upstream.text);
    const choice = data && data.choices && data.choices[0];
    content = choice && choice.message && choice.message.content ? String(choice.message.content) : '';
  } catch (e) {
    return respond(502, { ok: false, error: '模型响应不是合法 JSON' });
  }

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

  const answers = questions.map((q) => ({ id: q.id, text: byId.get(q.id) || '' }));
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
    answers,
    missing
  });
};
