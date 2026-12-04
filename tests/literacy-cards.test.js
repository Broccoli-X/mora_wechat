const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const route = 'pages/literacy-cards/literacy-cards';
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const auth = require('../utils/auth');
const hanzi = require('../utils/hanzi');

function capture(module, register) {
  let definition;
  const previous = global[register];
  global[register] = value => { definition = value; };
  delete require.cache[require.resolve(module)];
  try { require(module); } finally { global[register] = previous; }
  return definition;
}

function instance(definition) {
  return {
    ...definition,
    data: structuredClone(definition.data),
    setData(delta, done) { Object.assign(this.data, delta); if (done) done(); },
  };
}

test('分类卡按现有语文分类权限进入并复用静态笔顺弹层', () => {
  assert.ok(JSON.parse(read('app.json')).pages.includes(route));
  assert.match(read('pages/category/category.js'), /识字分类卡[^\n]+perm: 'literacy_cards'/);
  const config = JSON.parse(read(route + '.json'));
  assert.equal(config.usingComponents['stroke-sheet'], '/pages/reading/stroke-sheet/stroke-sheet');
  const markup = read(route + '.wxml');
  assert.match(markup, /<stroke-sheet[^>]+supplement-label="加载笔顺"/);
  assert.doesNotMatch(markup, /article-id=|播放笔顺/);
});

test('读取全站和家庭字表，支持筛选、分页和点字，权限被拒后清空数据', t => {
  const view = instance(capture('../' + route, 'Page'));
  t.mock.method(auth, 'getToken', () => 'local-test-token');
  t.mock.method(auth, 'getFamily', () => 'test-family');
  const perm = t.mock.method(auth, 'ensurePerm', (_, done) => done(true));
  let response = {
    statusCode: 200,
    data: {
      ok: true,
      references: [
        { title: '人教版一年级上册', grade: 1, term: '上册', groups: [{name:'一类字', chars:'行'}] },
        { title: '课标附录5', groups: [{name:'字表一', chars:'天'.repeat(72) + '佐'}] },
      ],
      data: [{ title: '家庭字表', grade: 2, term: '下册', groups: [{name:'二类字', chars:'草'}] }],
    },
  };
  const platform = { request(options) { options.success(response); options.complete(); } };
  const previousWx = global.wx;
  global.wx = platform;
  t.after(() => { global.wx = previousWx; });
  view.load();
  assert.equal(perm.mock.calls[0].arguments[0], 'literacy_cards');
  assert.deepEqual(view.data.options.map(item => item.title), ['人教版一年级上册', '课标附录5', '家庭字表']);
  view.openStroke({ currentTarget: { dataset: { char: '行', py: 'xíng' } } });
  assert.match(view.data.strokePinyin, /xíng.*háng/);
  view.closeStroke();
  view.changeSet({ detail: { value: '1' } });
  assert.equal(view.data.groups[0].cards.length, 72);
  view.changePage({ currentTarget: { dataset: { index: 0, step: 1 } } });
  assert.deepEqual(view.data.groups[0].cards.map(card => card.char), ['佐']);
  view.search({ detail: { value: '天' } });
  assert.equal(view.data.groups[0].page, 0);
  view.changeGrade({ detail: { value: '2' } });
  assert.equal(view.data.title, '家庭字表');
  response = { statusCode: 403, data: { ok: false } };
  view.load();
  assert.deepEqual(view.data.groups, []);
  assert.match(view.data.message, /未开通/);
});

test('分类卡缺笔顺时可重试，补齐后展示静态图且不关联文章', t => {
  const sheet = capture('../pages/reading/stroke-sheet/stroke-sheet', 'Component');
  const view = instance(sheet);
  Object.assign(view, sheet.methods);
  Object.assign(view.data, { char: '佐', pinyin: 'zuǒ', articleId: '' });
  t.mock.method(hanzi, 'fetchStrokes', (_, done) => done(null));
  let succeeds = false;
  const supplement = t.mock.method(hanzi, 'supplementStrokes', (_, done) => {
    if (succeeds) done({ strokes: ['M 0 0 L 2 3 Z'] });
    else done(null, 'stroke not found');
  });
  const render = t.mock.method(view, 'drawSteps', () => {});
  sheet.lifetimes.ready.call(view);
  assert.equal(view.data.canSupplement, true);
  view.supplement();
  assert.match(view.data.status, /未收录/);
  assert.equal(view.data.supplementing, false);
  succeeds = true;
  view.supplement();
  assert.equal(supplement.mock.calls[1].arguments[2].articleId, '');
  assert.equal(view.data.canSupplement, false);
  assert.equal(render.mock.callCount(), 1);
});
