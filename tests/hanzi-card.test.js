const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cardDir = path.join(__dirname, '../pages/hanzi');

const read = file => fs.readFileSync(path.join(cardDir, file), 'utf8');

test('详情与专注学习共享卡片内容，隐藏注音时同时收起声母、介母和韵母', () => {
  const include = '<include src="./card-content.wxml"';
  assert.ok(read('detail.wxml').includes(include));
  assert.ok(read('zen.wxml').includes(include));
  const card = read('card-content.wxml');
  assert.doesNotMatch(card, /class="(?:zen|page|detail-card)"/);
  assert.match(card, /wx:if="{{!pinyinHidden \|\| pinyinRevealed}}"[^>]*>{{item.py}}/);
  assert.match(card, /wx:if="{{item.py && \(!pinyinHidden \|\| pinyinRevealed\)}}"[^>]*class="d-decomp"/);
  for (const field of ['sm', 'md', 'fn', 'word']) assert.ok(card.includes('{{item.' + field + '}}'));
  assert.doesNotMatch(card, /<canvas\b/);
  const images = card.match(/<image\b[^>]+>/g) || [];
  assert.equal(images.filter(image => image.includes('src="{{strokeImage}}"')).length, 2,
    '田字格和逐笔分解均使用已导出的同一张图');
  assert.match(images[0], /width:{{sheetColumns \* 100 \/ 3}}%;height:{{sheetRows \* 100 \/ 3}}%/);
  assert.match(images[1], /left:-{{s\.x \* 100}}%;top:-{{s\.y \* 100}}%/);
  assert.match(card, /wx:if="{{steps\.length}}" class="d-order"/);
  assert.match(card, /第 {{s\.number}} 笔/);
  const detailStyle = read('detail.wxss');
  for (const selector of ['hw-box', 'stroke-step']) {
    const box = detailStyle.match(new RegExp('\\.' + selector + '\\s*\\{([^}]+)\\}'))[1];
    assert.match(box, /overflow:\s*hidden/);
  }
  for (const file of ['detail.wxml', 'zen.wxml']) {
    const markup = read(file);
    assert.equal((markup.match(/<canvas\b/g) || []).length, 1);
    assert.match(markup, /<canvas[^>]*id="card-renderer"/);
  }
  assert.match(card, /class="hw-char">{{item.char}}/);
  assert.match(card, /wx:if="{{strokeCount}}"[^>]*class="d-strokecount"/);
  assert.match(card, /wx:elif="{{showStrokeOrder && strokeUnavailable}}"[^>]*>暂无笔顺数据/);
  assert.match(card, /bindtap="onToggleMaster"/);
  assert.match(card, /bindtap="onToggleCardPinyin"/);
  assert.match(card, /bindtap="onPrev"/);
  assert.match(card, /bindtap="onNext"/);
});

test('专注学习保留退出，短卡随内容撑开，超过可用高度才滚动，换卡后回到字头', () => {
  const zen = read('zen.wxml');
  const css = read('zen.wxss');
  assert.equal(JSON.parse(read('zen.json')).navigationStyle, 'custom');
  assert.match(css, /@import ["']\.\.\/letters\/zen\.wxss["']/);
  assert.match(css, /@import ["']\.\/detail\.wxss["']/);
  assert.match(zen, /<[^>]*class="zen-close"[^>]*(?:catch|bind)tap="onClose"/);
  assert.doesNotMatch(zen, /masteredCount|已掌握\s*{{[^}]+}}\s*\//);
  assert.match(zen, /in-{{dir}}-{{seq % 2}}/);
  assert.match(zen, /out-{{\w+}}-{{seq % 2}}/);
  const scrollStyle = css.match(/\.card-scroll\s*\{([^}]+)\}/)[1];
  assert.match(scrollStyle, /overflow-y\s*:\s*auto/);
  for (const name of ['zen-stage', 'zen-card', 'card-scroll']) {
    const style = css.match(new RegExp('\\.' + name + '\\s*\\{([^}]+)\\}'))[1];
    assert.match(style, /min-height\s*:\s*0/);
    assert.doesNotMatch(style, /(?:^|;)\s*height\s*:\s*[\d.]/, name + ' 不应强制拉高短卡');
  }
  assert.match(zen, /wx:for="{{\[seq\]}}"[^>]*wx:key="\*this"/);
  assert.match(zen, /class="[^"]*\bcard-scroll\b[^"]*"[^>]*>[\s\S]*?<include src="\.\/card-content\.wxml"/);
  assert.equal(zen.match(/<include /g).length, 1, '离场卡不重复挂载画布和交互控件');
});

function open(pageName) {
  let definition;
  global.Page = value => { definition = value; };
  const file = require.resolve(path.join(cardDir, pageName));
  delete require.cache[file];
  require(file);
  const family = pageName + '-stroke-race';
  const rare = '𠮷', other = '𪚥';
  const dataset = {
    groups: [['lesson', '生字课', [rare, other]], ['extra', '补充课', [rare]]],
    chars: [[rare, ['jí', 'j', '', 'í'], '吉祥', 'lesson'], [other, ['zhé', 'zh', '', 'é'], '', 'lesson'],
      [rare, ['jí', 'j', '', 'í'], '补充组词', 'extra']],
  };
  const storage = new Map([['mora-auth-token', 'token'], ['mora-auth-family', family],
    ['mora-hanzi-dataset-v1', { family, data: dataset, updatedAt: 1 }]]);
  const fetches = [], queries = [], exports = [];
  global.wx = {
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    setNavigationBarTitle() {},
    getWindowInfo: () => ({ pixelRatio: 2 }),
    request(req) {
      if (req.url.includes('/api/perms?')) {
        req.success({ statusCode: 200, data: { ok: true, perms: ['chars'] } });
      } else if (req.url.includes('/api/hanzi-stroke?')) {
        fetches.push(req);
      } else {
        assert.match(req.url, /\/api\/progress/);
      }
    },
    canvasToTempFilePath(options) { exports.push(options); },
    createSelectorQuery() {
      const query = {
        in: () => query, fields: () => query,
        select(selector) { assert.equal(selector, '#card-renderer'); return query; },
        exec: callback => queries.push(callback),
      };
      return query;
    },
  };
  const page = { ...definition, data: { ...definition.data },
    setData(changes, callback) { Object.assign(this.data, changes); if (callback) callback(); } };
  page.onLoad(pageName === 'detail' ? { g: 'lesson', c: rare, group: 'lesson' } : { g: 'lesson' });
  return { page, fetches, queries, exports, rare, other };
}

function strokeResponse(count) {
  const strokes = Array.from({ length: count }, (_, i) => 'M' + (10 + i) + ' 8 L26 50 L2 30 Z');
  return { statusCode: 200, data: { ok: true, data: { strokes } } };
}

function renderer() {
  const colors = [];
  const ctx = new Proxy({ fill() { colors.push(this.fillStyle); } }, {
    get: (obj, key) => key in obj ? obj[key] : () => {},
  });
  return { node: { getContext: () => ctx }, colors };
}

function exportPending(state, canvas) {
  const query = state.queries.shift();
  assert.equal(typeof query, 'function', '应已查询屏外画布');
  query([canvas]);
  const png = state.exports.shift();
  assert.ok(png, '应已请求导出图集');
  assert.equal(png.canvas, canvas.node);
  assert.equal(png.fileType, 'png');
  return png;
}

function exported(request, path) {
  const result = { tempFilePath: path };
  request.success(result);
  if (request.complete) request.complete(result);
}

for (const name of ['detail', 'zen']) {
  test(name + ' 同组翻回同字时丢弃旧笔顺，成功导出后才发布整字图片', () => {
    const state = open(name);
    const { page, fetches, queries, rare, other } = state;
    assert.equal(page.data.showStrokeOrder, name === 'detail');
    assert.equal(page.data.total, 2);
    assert.equal(page.data.item.word, '吉祥');
    assert.equal(page.data.item.char, rare);
    const first = fetches.shift();
    page.onPrev();
    assert.equal(page.data.item.char, other);
    assert.equal(page.data.pos, 2);
    const middle = fetches.shift();
    page.onNext();
    assert.equal(page.data.pos, 1);
    const current = fetches.shift();
    middle.success(strokeResponse(2));
    first.success(strokeResponse(1));
    assert.equal(queries.length, 0);
    current.success(strokeResponse(3));
    const canvas = renderer();
    const png = exportPending(state, canvas);
    assert.equal(page.data.strokeImage, '');
    assert.deepEqual(page.data.steps, []);
    exported(png, 'wxfile://three.png');
    assert.equal(page.data.strokeImage, 'wxfile://three.png');
    assert.equal(page.data.strokeCount, 3);
    if (name === 'detail') {
      assert.deepEqual(page.data.steps.map(s => [s.x, s.y]), [[0, 3], [1, 3], [2, 3]]);
      assert.deepEqual(canvas.colors, [
        '#333333', '#333333', '#333333',
        '#e5ddd0', '#e5ddd0', '#c62e2e',
        '#e5ddd0', '#333333', '#c62e2e',
        '#333333', '#333333', '#c62e2e',
      ]);
    } else {
      assert.deepEqual(page.data.steps, []);
      assert.deepEqual(canvas.colors, ['#333333', '#333333', '#333333']);
    }
  });
}

test('同一画布导出中翻页时保持串行，过期图片不会覆盖新卡', () => {
  const state = open('zen');
  const { page, fetches } = state;
  fetches.shift().success(strokeResponse(2));
  const canvas = renderer();
  const old = exportPending(state, canvas);
  page.onNext();
  fetches.shift().success(strokeResponse(5));
  assert.equal(state.exports.length, 0);
  exported(old, 'wxfile://old.png');
  assert.equal(page.data.strokeImage, '');
  const next = exportPending(state, canvas);
  exported(next, 'wxfile://new.png');
  assert.equal(page.data.strokeImage, 'wxfile://new.png');
  assert.equal(page.data.strokeCount, 5);
});

test('迟到的画布节点、已经退出页面的笔顺均不触发导出', () => {
  const state = open('detail');
  const { page, fetches, queries } = state;
  fetches.shift().success(strokeResponse(4));
  const stale = queries.shift();
  page.onNext();
  stale([{ node: { getContext() { assert.fail('使用了前一张卡的画布'); } } }]);
  assert.equal(state.exports.length, 0);
  page.onUnload();
  fetches.shift().success(strokeResponse(3));
  assert.equal(queries.length, 0);
  assert.equal(page.data.strokeImage, '');
});

test('无笔顺或导出失败时回退汉字，仍可翻到下一卡', () => {
  const state = open('zen');
  const { page, fetches, rare, other } = state;
  fetches.shift().success({ statusCode: 200, data: { ok: true, data: null } });
  assert.equal(page.data.strokeUnavailable, true);
  assert.equal(page.data.item.char, rare);
  page.onNext();
  fetches.shift().success(strokeResponse(2));
  const png = exportPending(state, renderer());
  png.fail({ errMsg: 'export failed' });
  if (png.complete) png.complete();
  assert.equal(page.data.strokeImage, '');
  assert.deepEqual(page.data.steps, []);
  assert.equal(page.data.item.char, other);
  page.onNext();
  assert.equal(page.data.item.char, rare);
  fetches.shift().success(strokeResponse(1));
  exported(exportPending(state, renderer()), 'wxfile://retry.png');
  assert.equal(page.data.strokeImage, 'wxfile://retry.png');
});

test('普通详情为多笔画的每一笔生成可裁切的图格，翻页会清空旧分解', () => {
  const state = open('detail');
  const { page, fetches } = state;
  fetches.shift().success(strokeResponse(56));
  const canvas = renderer();
  exported(exportPending(state, canvas), 'wxfile://long.png');
  const { steps, sheetColumns, sheetRows } = page.data;
  assert.ok(sheetColumns >= 3 && sheetRows >= 3 + Math.ceil(56 / sheetColumns));
  assert.equal(steps.length, 56);
  steps.forEach((step, i) => assert.deepEqual([step.number, step.x, step.y],
    [i + 1, i % sheetColumns, 3 + Math.floor(i / sheetColumns)]));
  assert.equal(canvas.node.width / sheetColumns, canvas.node.height / sheetRows);
  page.onNext();
  assert.equal(page.data.strokeImage, '');
  assert.deepEqual(page.data.steps, []);
});

test('专注学习中的多笔画字只绘制一遍整字，仍显示完整笔数', () => {
  const state = open('zen');
  const { page, fetches } = state;
  fetches.shift().success(strokeResponse(56));
  const canvas = renderer();
  exported(exportPending(state, canvas), 'wxfile://zen-full.png');
  assert.equal(page.data.strokeImage, 'wxfile://zen-full.png');
  assert.equal(page.data.strokeCount, 56);
  assert.deepEqual([page.data.sheetColumns, page.data.sheetRows], [3, 3]);
  assert.deepEqual(page.data.steps, []);
  assert.deepEqual(canvas.colors, Array(56).fill('#333333'));
  const seq = page.data.seq;
  page.onNext();
  assert.equal(page.data.seq, seq + 1);
  assert.equal(page.data.strokeImage, '');
  assert.equal(page.data.strokeCount, 0);
});
