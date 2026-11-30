/* 识记学习与网页版识记录入共用批次接口。列表只含概要，打开批次再拉条目。
   学习页可以读取本机缓存。维护页通过服务端确认写入后更新缓存。
   识图图片地址使用 GET /api/image?id=<img>，功能权限键为 recognition。 */
const auth = require('./auth');

const API_BASE = 'https://www.tcued.com';
const IMG_API = API_BASE + '/api/image?id=';
const LIST_KEY = 'mora-recognition-batches-v1';   // 批次列表缓存
const ITEM_KEY = 'mora-recognition-batch-v2';     // 按 id 的整批内容缓存(秒开禅模式/离线兜底)
/* v1 是「学英语按小写单词校验」那版写的缓存:face 被转成了小写、含空格的条目那时已丢,
   命中它会先渲染出一版不是家长原样的卡面(小写/缺条)。读到即作废并清掉,一律回服务端取 */
const LEGACY_ITEM_KEY = 'mora-recognition-batch-v1';
const CACHE_MAX = 60;                             // 缓存的批次数上限,超出按 updatedAt 淘汰最旧

/* 四科学科(识汉字 / 学英语 / 识图 / 学文章):与网页端 lib/recognition-core.js KINDS 同口径
   (id/名称/学科/图标/主色一致,两端变更需同步维护) */
const KINDS = [
  { id: 'hanzi', name: '识汉字', subject: '语文', icon: '📖', main: '#c9392b' },
  /* 显示名是「学英语」(网页端 2026-09-14 由「认单词」改名),但 id 仍是 words:
     历史批次与接口的 subject 值都不动 */
  { id: 'words', name: '学英语', subject: '英语', icon: '🔤', main: '#177a3e' },
  { id: 'image', name: '识图',   subject: '其他', icon: '🖼️', main: '#8a5a2b' },
  /* 学文章:条目是 { text } 一段原文(一行一段拆开,或整篇存一条带换行),没有答案栏;
     批次带 lang(zh/en,记语文/英语),标题可不填——显示名取首条原文开头(见 titleOf) */
  { id: 'article', name: '学文章', subject: '语文/英语', icon: '📄', main: '#2b57d6' },
];
const KIND_IDS = KINDS.map(k => k.id);
const META = {};
KINDS.forEach(k => { META[k.id] = k; });

function kindOf(id) {
  return META[id] || { id: id, name: id || '未分类', subject: '', icon: '📌', main: '#5f6b7d' };
}

/* ── 日期:YYYY-MM-DD 一律按本地解释(不走 Date(s),避免按 UTC 解析的时区偏移) ── */
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const WEEKDAY_CN = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

function parseDate(s) {
  if (!DATE_RE.test(s || '')) return null;
  const p = String(s).split('-').map(Number);
  const d = new Date(p[0], p[1] - 1, p[2]);
  return (d.getFullYear() === p[0] && d.getMonth() === p[1] - 1 && d.getDate() === p[2]) ? d : null;
}

/* 2026-09-11 → 9月11日(取不到返回空串,卡片不显示半个日期) */
function fmtCN(s) {
  const d = parseDate(s);
  return d ? (d.getMonth() + 1) + '月' + d.getDate() + '日' : '';
}

function weekdayCN(s) {
  const d = parseDate(s);
  return d ? WEEKDAY_CN[d.getDay()] : '';
}

/* ── 条目清洗:只判「能不能渲染」与长度保护,不复刻服务端的字面校验 ──
   内容以服务端为真源(写入时已按网页端规则校验过),客户端再判一次曾闯祸:
   网页端「学英语支持整句、保留大写」(2026-09-11)后,小程序仍按旧的小写单词规则
   静默丢掉含空格的课本人名(Yang Ling / Liu Tao …),11 条只显示 6 条。
   故这里只挡「没东西可认」的条目,并把过长文本截到显示上限;规则以后再变也不会悄悄吃内容。 */
const TITLE_MAX = 30;
const NOTE_MAX = 60;
const ANSWER_MAX = 60;     // 拼音/中文/名称(句子释义长一点也放得下,与网页端同款)
const EXTRA_MAX = 40;      // 组词 / 音标 / 英文
const ITEMS_MAX = 60;      // 一个批次最多多少条
const FACE_MAX = 200;       // 学英语:单词或整句(与网页端 FACE_MAX 同款)
const HANZI_FACE_MAX = 8;  // 汉字或词语
const HANZI = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u{20000}-\u{323af}]/u;
const HANZI_CHAR_RE = new RegExp('^' + HANZI.source + '$', 'u');
const HANZI_WORD_RE = new RegExp('^' + HANZI.source + '{1,8}$', 'u');
const HANZI_RUNS = new RegExp(HANZI.source + '+', 'gu');
const IMAGE_FACE_MAX = 200; // 识图文字也可是一句话
const TEXT_MAX = 2000;     // 学文章一条原文的上限(一段或整篇存一条,与网页端 TEXT_MAX 同口径;
                           // 服务端写入时已拒收超长,这里截断只是防御)
const PREVIEW_MAX = 48;    // 学文章网格卡预览字段的上限(展示以样式两行省略为准)
const IMG_ID_RE = /^img[0-9a-z]{4,30}$/;
const BATCH_ID_RE = /^rb[0-9a-z]{4,30}$/;   // 与服务端 BATCH_ID 同款

function clean(s, max) {
  return typeof s === 'string' ? Array.from(s.trim()).slice(0, max).join('') : '';
}

function normalizeItem(subject, it) {
  if (!it || typeof it !== 'object') return null;
  if (subject === 'article') {
    /* 学文章:条目就是一段原文(含换行照原样),没有答案栏;太长不静默截丢,只按上限防御 */
    const text = typeof it.text === 'string' ? it.text.trim() : '';
    if (!text) return null;                     // 没原文可读
    return { text: clean(text, TEXT_MAX) };
  }
  const answer = clean(it.answer, ANSWER_MAX);
  const extra = clean(it.extra, EXTRA_MAX);
  const img = typeof it.img === 'string' && IMG_ID_RE.test(it.img) ? it.img : '';
  if (subject === 'words') {
    const face = clean(it.face, FACE_MAX);      // 单词或整句,大小写照原样
    if (!face) return null;                     // 没字可认
    return { face: face, answer: answer, extra: extra };
  }
  const face = clean(it.face, subject === 'image' ? IMAGE_FACE_MAX : HANZI_FACE_MAX);
  if (subject === 'image') {
    if (!face && !img && !answer && !extra) return null;
    const o = { face: face, answer: answer, extra: extra };
    if (img) o.img = img;
    return o;
  }
  if (subject === 'hanzi') {
    if (!face) return null;
    return { face: face, answer: answer, extra: extra };
  }
  return null;                                  // 未知学科:不猜怎么渲染
}

/* 列表概要清洗:学科合法 + 名称非空(学文章可不填)+ 日期合法才收;count 只认非负整数(接口给的是条目数)。
   preview 是服务端给的首条预览(前 20 字,专为无标题文章的列表页显示);lang 仅学文章有(zh/en 之外按 zh) */
function normalizeBrief(b) {
  if (!b || typeof b !== 'object' || KIND_IDS.indexOf(b.subject) < 0) return null;
  const art = b.subject === 'article';
  const title = clean(b.title, TITLE_MAX);
  if ((!title && !art) || !parseDate(b.day)) return null;
  const n = Number.isInteger(b.count) && b.count > 0 ? Math.min(b.count, ITEMS_MAX) : 0;
  const out = {
    id: String(b.id || ''),
    subject: b.subject,
    title: title,
    day: b.day,
    note: clean(b.note, NOTE_MAX),
    count: n,
    updatedAt: Number.isInteger(b.updatedAt) ? b.updatedAt : 0,
    preview: clean(b.preview, 20),
  };
  if (art) out.lang = b.lang === 'en' ? 'en' : 'zh';
  return out;
}

/* 整批清洗:概要 + items(逐条清洗、1~60 条,一条都不剩视为坏批次返回 null) */
function normalizeBatch(b) {
  const brief = normalizeBrief(b);
  if (!brief || !BATCH_ID_RE.test(brief.id)) return null;
  const items = (Array.isArray(b.items) ? b.items : [])
    .map(it => normalizeItem(b.subject, it)).filter(Boolean).slice(0, ITEMS_MAX);
  if (!items.length) return null;
  const out = {
    id: brief.id, subject: brief.subject, title: brief.title, day: brief.day,
    note: brief.note, count: items.length, items: items, updatedAt: brief.updatedAt,
    preview: brief.preview,
  };
  if (brief.lang) out.lang = brief.lang;        // 学文章才带语种
  return out;
}

/* 批次显示名:有名称用名称;学文章可不命名,取首条原文(整批)/概要预览(列表)开头当名字,
   再没有叫「未命名」——与网页端 displayName 同口径。列表卡、批次页导航标题、禅模式顶部胶囊
   共用这一个兜底,别的地方不要再自己拼;换行压成空格,免得折行的名字难看 */
function titleOf(b) {
  if (b && b.title) return b.title;
  const first = (b && b.items && b.items[0]) || {};
  const t = String(first.text || (b && b.preview) || '').replace(/\s+/g, ' ').trim();
  if (!t) return '未命名';
  return t.slice(0, 12) + (t.length > 12 ? '…' : '');
}

/* 列表顺序:日期倒序,同日按录入时间倒序(与服务端 ORDER BY day DESC, updated_at DESC 一致) */
function sortBatches(list) {
  return (list || []).slice().sort((a, b) =>
    a.day < b.day ? 1 : a.day > b.day ? -1 : (b.updatedAt || 0) - (a.updatedAt || 0));
}

/* 概览(列表页顶部胶囊):批次数 / 条目总数 / 最近日期 */
function statsOf(list) {
  const arr = (list || []).filter(Boolean);
  return {
    batches: arr.length,
    items: arr.reduce((s, b) => s + (b.count || 0), 0),
    lastDay: arr.reduce((d, b) => (b.day > d ? b.day : d), ''),
  };
}

/* 学科分节(列表页):按 KINDS 固定顺序(识汉字→学英语→识图→学文章),空科不呈现;
   节内沿用 day 倒序。批次卡要显示的显示名兜底/日期文案/学科名/条数单位在这里补好,页面不拼字符串 */
function sections(list) {
  const all = sortBatches((list || []).filter(Boolean));
  return KINDS.map(k => ({
    key: k.id, name: k.name, subject: k.subject, icon: k.icon, main: k.main,
    batches: all.filter(b => b.subject === k.id).map(b => Object.assign({}, b, {
      kindName: k.name,
      dispTitle: titleOf(b),
      unit: k.id === 'article' ? '段' : '条',
      dayCN: fmtCN(b.day) + (weekdayCN(b.day) ? ' ' + weekdayCN(b.day) : ''),
    })),
  })).filter(s => s.batches.length);
}

/* ── 卡面视图:批次网格与禅模式共用(三科同一套字段,页面一套 markup 渲染) ──
   face 主面(汉字/单词或整句/无图条目的 emoji)、answer/extra 副行、imgUrl 识图图片地址;
   labelA/labelB 是两行副行的标签(拼音·组词 / 中文·音标 / 名称·英文);
   fs/ansFs 是字号档(单词与整句长度差很大,短词大字、长句缩小才排得下);
   flip=true 的学科在禅模式里翻面看意思(正面只给主体,答案不露) */
function faceSize(subject, face) {
  if (subject !== 'words') return '';
  const n = (face || '').length;
  return n <= 10 ? 'lg' : n <= 24 ? 'md' : 'sm';
}

/* 背面的意思(中文/名称)字号档:整句释义也要放得下 */
function answerSize(answer) {
  const n = (answer || '').length;
  return n <= 6 ? 'lg' : n <= 14 ? 'md' : 'sm';
}

/* 学文章卡面字号档:短段大字、长文中字、整篇小字(超一屏由禅模式卡内上下滚动) */
function artSize(text) {
  const n = (text || '').length;
  return n <= 40 ? 'lg' : n <= 150 ? 'md' : 'sm';
}

function itemView(subject, it, i) {
  const k = kindOf(subject);
  const idx = i == null ? 0 : i;
  if (subject === 'article') {
    const text = (it && it.text) || '';
    const one = text.replace(/\s+/g, ' ').trim();
    return {
      i: idx,
      kind: subject,
      color: k.main,
      text: text,                    // 全文(保留换行,禅模式 pre-wrap 展示)
      preview: one.slice(0, PREVIEW_MAX) + (one.length > PREVIEW_MAX ? '…' : ''),
      paraNo: idx + 1,               // 第 N 段(批次页网格的行首标)
      artFs: artSize(text),
      /* 无答案栏可藏:不翻面,正面即全文 */
      flip: false,
      flipped: false,
    };
  }
  const img = (it && it.img) || '';
  const face = (it && it.face) || '';
  const answer = (it && it.answer) || '';
  return {
    i: i == null ? 0 : i,
    kind: subject,
    color: k.main,
    face: face,
    fs: faceSize(subject, face),
    answer: answer,
    ansFs: answerSize(answer),
    extra: (it && it.extra) || '',
    img: img,
    imgUrl: img ? IMG_API + encodeURIComponent(img) : '',
    labelA: subject === 'hanzi' ? '拼音' : subject === 'words' ? '中文' : '名称',
    labelB: subject === 'hanzi' ? '组词' : subject === 'words' ? '音标' : '英文',
    flip: true,
    flipped: false,
  };
}

function itemViews(subject, items) {
  return (items || []).map((it, i) => itemView(subject, it, i));
}

/* 批次视图(详情页头部 + 禅模式):学科口径、显示名兜底、日期文案、语种/单位/开始文案、
   卡片数组一次给全 */
function batchView(b) {
  if (!b) return null;
  const k = kindOf(b.subject);
  const art = b.subject === 'article';
  const n = (b.items || []).length;
  return {
    id: b.id,
    title: titleOf(b),
    note: b.note || '',
    kind: k.id, kindName: k.name, kindIcon: k.icon, main: k.main, subjectText: k.subject,
    langText: art ? (b.lang === 'en' ? '英语' : '语文') : '',
    unit: art ? '段' : '条',
    goText: art ? '▶ 开始学习（共 ' + n + ' 段）' : '🔀 开始认读（' + n + ' 张）',
    day: b.day,
    dayCN: fmtCN(b.day) + (weekdayCN(b.day) ? ' ' + weekdayCN(b.day) : ''),
    count: n,
    items: itemViews(b.subject, b.items),
  };
}

/* ── 本机缓存:列表 / 按 id 的整批内容(都过一遍清洗,脏缓存当没有) ── */
function loadBatches() {
  try {
    const a = wx.getStorageSync(LIST_KEY);
    return sortBatches((Array.isArray(a) ? a : []).map(normalizeBrief).filter(Boolean));
  } catch (e) {
    return [];
  }
}

function saveBatches(list) {
  try { wx.setStorageSync(LIST_KEY, sortBatches(list).slice(0, CACHE_MAX)); }
  catch (e) { /* 存储不可用:本次内存生效 */ }
}

function loadCache() {
  try { wx.removeStorageSync(LEGACY_ITEM_KEY); }   // 旧版缓存一律作废(键已不存在时是无操作)
  catch (e) { /* 存储不可用忽略 */ }
  try {
    const m = wx.getStorageSync(ITEM_KEY);
    return (m && typeof m === 'object' && !Array.isArray(m)) ? m : {};
  } catch (e) {
    return {};
  }
}

function saveBatch(batch) {
  if (!batch || !BATCH_ID_RE.test(batch.id || '')) return;
  const m = loadCache();
  m[batch.id] = batch;
  const ids = Object.keys(m);
  if (ids.length > CACHE_MAX) {
    ids.sort((a, b) => (m[a].updatedAt || 0) - (m[b].updatedAt || 0));
    ids.slice(0, ids.length - CACHE_MAX).forEach(k => { delete m[k]; });
  }
  try { wx.setStorageSync(ITEM_KEY, m); }
  catch (e) { /* 同上 */ }
}

function loadBatch(id) {
  const m = loadCache();
  return (id && m[id]) ? normalizeBatch(m[id]) : null;
}

/* 禅模式取数交接:批次页点卡片时 setCurrent(免一次请求);深链/重启回落到本机缓存,
   都拿不到再由页面拉远端。id 不符(换了批次)时视为没有。
   交接还记下所属家庭:换家庭登录后本机缓存会被 purgeLocalFamilyData 清掉,
   内存里的交接若不带家庭判定会串上一家的内容(与本地缓存同一条隔离红线)。 */
let writeRevision = 0; // 丢弃在本次维护操作前发出的旧读取结果
let cur = null;
let curFamily = '';

function setCurrent(batch) {
  cur = (batch && BATCH_ID_RE.test(batch.id || '')) ? batch : null;
  curFamily = auth.getFamily();
}

function current(id) {
  if (!cur || auth.getFamily() !== curFamily) return null;
  return (!id || cur.id === id) ? cur : null;
}

/* 拉批次列表:成功 done(列表);失败(未登录/离线/未开通)done(null) 由页面用缓存渲染。
   401 清会话弹登录门(与其它模块一致) */
function fetchBatches(done) {
  const revision = writeRevision;
  const token = auth.getToken();
  if (!token) { if (done) done(null); return; }
  wx.request({
    url: API_BASE + '/api/recognition/batches?token=' + encodeURIComponent(token),
    method: 'GET',
    success(res) {
      if (token !== auth.getToken()) { if (done) done(null); return; }
      if (revision !== writeRevision) { fetchBatches(done); return; }
      if (res.statusCode === 401) { auth.on401(); if (done) done(null); return; }
      const j = res.data;
      if (res.statusCode !== 200 || !j || !j.ok || !Array.isArray(j.batches)) {
        if (done) done(null);
        return;
      }
      const list = sortBatches(j.batches.map(normalizeBrief).filter(Boolean));
      saveBatches(list);
      if (done) done(list);
    },
    fail() { if (done) done(null); },
  });
}

/* 拉某批整批内容:成功 done(批次, null);404 done(null, 'notfound')(批次被家长删了);
   离线 done(null, 'net');未登录 done(null, 'auth') */
function fetchBatch(id, done) {
  const revision = writeRevision;
  if (!BATCH_ID_RE.test(id || '')) { if (done) done(null, 'notfound'); return; }
  const token = auth.getToken();
  if (!token) { if (done) done(null, 'auth'); return; }
  wx.request({
    url: API_BASE + '/api/recognition/batch?token=' + encodeURIComponent(token) +
         '&id=' + encodeURIComponent(id),
    method: 'GET',
    success(res) {
      if (token !== auth.getToken()) { if (done) done(null, 'auth'); return; }
      if (revision !== writeRevision) { fetchBatch(id, done); return; }
      if (res.statusCode === 401) { auth.on401(); if (done) done(null, 'auth'); return; }
      if (res.statusCode === 404) { forgetBatch(id); if (done) done(null, 'notfound'); return; }
      const j = res.data;
      const b = (res.statusCode === 200 && j && j.ok) ? normalizeBatch(j.batch) : null;
      if (!b) { if (done) done(null, 'bad'); return; }
      saveBatch(b);
      if (done) done(b, null);
    },
    fail() { if (done) done(null, 'net'); },
  });
}

function newId() {
  return 'rb' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function splitHanzi(text) {
  return String(text || '').match(HANZI_RUNS) || [];
}

function itemError(subject, item) {
  if (!item) return '缺少内容';
  if (subject === 'article') {
    const value = (item.text || '').trim();
    return value && Array.from(value).length <= TEXT_MAX ? '' : '请填写 1 至 2000 字的原文';
  }
  const face = (item.face || '').trim();
  const answer = (item.answer || '').trim();
  const extra = (item.extra || '').trim();
  if (Array.from(answer).length > ANSWER_MAX || Array.from(extra).length > EXTRA_MAX) {
    return '答案最多 60 字，补充说明最多 40 字';
  }
  if (subject === 'image') {
    if (item.img && !IMG_ID_RE.test(item.img)) return '图片信息有误，请重新选图';
    if (!face && !answer && !extra && !item.img) return '请添加图片或填写文字、名称、英文中的一项';
    if (Array.from(face).length > IMAGE_FACE_MAX || /[\u0000-\u001f\u007f]/.test(face)) {
      return '请填写一行 200 字以内的文字';
    }
  } else if (subject === 'hanzi') {
    if (!HANZI_WORD_RE.test(face)) return '请填写 1 至 8 个汉字';
    if (!answer) return '请填写拼音';
  } else {
    if (!face || Array.from(face).length > FACE_MAX || /[\u0000-\u001f\u007f\u4e00-\u9fff]/.test(face)) {
      return '请填写 200 字以内的英文单词或句子';
    }
    if (!answer) return '请填写中文释义';
  }
  return '';
}

function validateDraft(b) {
  if (!b || !BATCH_ID_RE.test(b.id || '')) return '批次编号无效，请重新打开';
  if (KIND_IDS.indexOf(b.subject) < 0) return '请选择学习类型';
  const title = (b.title || '').trim();
  if (!title && b.subject !== 'article') return '请填写批次名称';
  if (Array.from(title).length > TITLE_MAX) return '批次名称最多 30 字';
  if (Array.from((b.note || '').trim()).length > NOTE_MAX) return '备注最多 60 字';
  if (!parseDate(b.day)) return '请选择有效日期';
  if (b.subject === 'article' && !['zh', 'en'].includes(b.lang)) return '请选择文章语种';
  if (!Array.isArray(b.items) || !b.items.length || b.items.length > ITEMS_MAX) return '请添加 1 至 60 条学习内容';
  for (let i = 0; i < b.items.length; i++) {
    const error = itemError(b.subject, b.items[i]);
    if (error) return '第 ' + (i + 1) + ' 条：' + error;
  }
  return '';
}

function postBatch(path, data, done) {
  const token = auth.getToken();
  if (!token) { done(null, '请先登录'); return; }
  wx.request({
    url: API_BASE + '/api/recognition/' + path,
    method: 'POST',
    header: { 'Content-Type': 'application/json' },
    data: Object.assign({ token }, data),
    success(res) {
      if (token !== auth.getToken()) { done(null, '登录状态已改变，请重新打开'); return; }
      const j = res.data || {};
      if (res.statusCode === 401 || j.error === 'password change required') {
        auth.on401();
        done(null, '请重新登录');
      } else if (res.statusCode === 403) {
        done(null, '本家庭未开通识记学习');
      } else if (res.statusCode === 200 && j.ok) {
        done(j, '');
      } else if (j.error === 'too large') {
        done(null, '本批内容过长，请分为两个批次');
      } else {
        done(null, '操作失败，请核对内容后重试');
      }
    },
    fail() { done(null, '连接失败，请检查网络后重试'); },
  });
}

function submitBatch(draft, done) {
  const error = validateDraft(draft);
  if (error) { done(null, error); return; }
  const batch = normalizeBatch(draft);
  const first = batch.items[0];
  batch.preview = clean(first.text || first.face, 20);
  postBatch('batch', { batch }, (result, errorText) => {
    if (!result || result.id !== batch.id) {
      done(null, errorText || '保存结果异常，请刷新后重试');
      return;
    }
    writeRevision++;
    batch.updatedAt = Date.now();
    saveBatch(batch);
    saveBatches([normalizeBrief(batch), ...loadBatches().filter(b => b.id !== batch.id)]);
    setCurrent(batch);
    done(batch, '');
  });
}

function forgetBatch(id) {
  const cache = loadCache();
  delete cache[id];
  try { wx.setStorageSync(ITEM_KEY, cache); } catch (e) { /* 存储不可用 */ }
  saveBatches(loadBatches().filter(b => b.id !== id));
  if (current(id)) setCurrent(null);
}

function deleteBatch(id, done) {
  if (!BATCH_ID_RE.test(id || '')) { done(false, '批次编号无效'); return; }
  postBatch('batch/delete', { id }, (result, errorText) => {
    if (!result) { done(false, errorText); return; }
    writeRevision++;
    forgetBatch(id);
    done(true, '');
  });
}

/* 禅模式换卡:批次内顺序走一张(首尾循环),d=+1 下一张 / d=-1 上一张 */
function stepIndex(curIdx, d, total) {
  const n = total || 0;
  if (n <= 0) return 0;
  return ((curIdx + d) % n + n) % n;
}

module.exports = {
  API_BASE, IMG_API, KINDS, KIND_IDS, kindOf,
  TITLE_MAX, NOTE_MAX, ANSWER_MAX, EXTRA_MAX, ITEMS_MAX, FACE_MAX, HANZI_FACE_MAX, IMAGE_FACE_MAX, TEXT_MAX, PREVIEW_MAX,
  DATE_RE, IMG_ID_RE, BATCH_ID_RE, LIST_KEY, ITEM_KEY, LEGACY_ITEM_KEY,
  parseDate, fmtCN, weekdayCN,
  normalizeItem, normalizeBrief, normalizeBatch, sortBatches, statsOf, sections, titleOf,
  faceSize, answerSize, artSize, itemView, itemViews, batchView,
  loadBatches, saveBatches, loadBatch, saveBatch, setCurrent, current,
  fetchBatches, fetchBatch, HANZI_CHAR_RE, splitHanzi, newId, validateDraft, submitBatch, deleteBatch, stepIndex,
};
