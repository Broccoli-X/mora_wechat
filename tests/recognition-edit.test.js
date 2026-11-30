const test = require('node:test');
const assert = require('node:assert/strict');

const rc = require('../utils/recognition');

function load(file) {
  let config;
  global.Page = page => { config = page; };
  delete require.cache[require.resolve(file)];
  require(file);
  const page = Object.create(config);
  page.data = JSON.parse(JSON.stringify(config.data));
  page.setData = patch => {
    for (const [field, value] of Object.entries(patch)) {
      const row = /^items\[(\d+)\]\.(\w+)$/.exec(field);
      if (row) page.data.items[Number(row[1])][row[2]] = value;
      else page.data[field] = value;
    }
  };
  return page;
}

function setup(permissions = ['recognition']) {
  const store = new Map([['mora-auth-token', 'T']]);
  const requests = [];
  const navs = [];
  let modal;
  global.wx = {
    getStorageSync: key => store.get(key),
    setStorageSync: (key, val) => store.set(key, val),
    removeStorageSync: key => store.delete(key),
    request(options) {
      if (options.url.includes('/api/perms')) {
        options.success({ statusCode: 200, data: { ok: true, perms: permissions } });
      } else requests.push(options);
    },
    setNavigationBarTitle() {}, showToast() {},
    navigateTo: options => navs.push(options.url),
    navigateBack: () => navs.push('back'),
    showModal: options => { modal = options; },
  };
  return {
    requests, navs,
    editor(options = {}) {
      const page = load('../pages/recognition/edit');
      page.onLoad(options);
      page.onShow();
      return page;
    },
    respond(body, code = 200) {
      requests.shift().success({ statusCode: code, data: body });
    },
    confirm(result) { modal.success({ confirm: result }); },
  };
}

const event = (dataset, value) => ({ currentTarget: { dataset }, detail: { value } });
const field = (name, value) => event({ field: name }, value);
const sample = { id: 'rbabc111', subject: 'words', title: '句子', day: '2026-11-30', items: [
  { face: 'How are you?', answer: '你好吗', extra: '' },
] };

test('维护入口从学习切换，家长入口直接进入维护态，批次卡分别进入学习和修改', () => {
  const ctx = setup();
  const p = load('../pages/recognition/recognition');
  p.onLoad({});
  p.onShow();
  ctx.respond({ ok: true, batches: [] });
  p.onTapBatch(event({ id: sample.id }));
  p.toggleManage();
  p.addBatch();
  p.onTapBatch(event({ id: sample.id }));
  assert.deepEqual(ctx.navs, [
    '/pages/recognition/batch?id=rbabc111', '/pages/recognition/edit', '/pages/recognition/edit?id=rbabc111',
  ]);
  p.toggleManage();
  p.onLoad({ manage: '1' });
  assert.equal(p.data.manage, true);
});

test('选字保留编辑中的条目、去重并清理空行，保存失败保留草稿，重试沿用同一 id', () => {
  const ctx = setup();
  const p = ctx.editor();
  p.setField(field('title', '本周生字'));
  p.addRow();
  p.inputItem(event({ i: 0, field: 'face' }, '山'));
  p.addRow();
  p.onPickHanzi({ detail: { items: [{ face: '山', answer: 'shān' }, { face: '水', answer: 'shuǐ', extra: '河水' }] } });
  assert.equal(p.data.items.length, 2);
  p.save();
  assert.match(p.data.message, /第 1 条/);
  p.inputItem(event({ i: 0, field: 'answer' }, 'shān'));
  p.save();
  p.save();
  assert.equal(ctx.requests.length, 1);
  const draft = ctx.requests[0].data.batch;
  assert.deepEqual(draft.items[1], { face: '水', answer: 'shuǐ', extra: '河水' });
  ctx.requests.shift().fail();
  assert.equal(p.data.busy, false);
  p.save();
  assert.equal(ctx.requests[0].data.batch.id, draft.id);
  ctx.respond({ ok: true, id: draft.id });
  assert.deepEqual(ctx.navs, ['back']);
  assert.equal(rc.loadBatch(draft.id).items.length, 2);
});

test('修改先取服务端完整批次，同 id 修改条目和备注；取消删除及删除确认', () => {
  const ctx = setup();
  let p = ctx.editor({ id: sample.id });
  assert.equal(p.data.state, 'loading');
  ctx.respond({ ok: true, batch: sample });
  p.inputItem(event({ i: 0, field: 'answer' }, '你最近好吗？'));
  p.setField(field('note', '朗读三遍'));
  p.save();
  const draft = ctx.requests[0].data.batch;
  assert.equal(draft.id, sample.id);
  assert.equal(draft.items[0].answer, '你最近好吗？');
  assert.equal(draft.note, '朗读三遍');
  ctx.respond({ ok: true, id: sample.id });

  p = ctx.editor({ id: sample.id });
  ctx.respond({ ok: true, batch: draft });
  p.deleteBatch();
  ctx.confirm(false);
  assert.equal(ctx.requests.length, 0);
  p.deleteBatch();
  ctx.confirm(true);
  assert.match(ctx.requests[0].url, /batch\/delete$/);
  assert.equal(ctx.requests[0].data.id, sample.id);
  ctx.respond({ ok: true });
  assert.equal(rc.loadBatch(sample.id), null);
});

test('批量粘贴按字词拆分，支持基本区和扩展区汉字，已选内容跳过', () => {
  const ctx = setup();
  const p = ctx.editor();
  p.setField(field('paste', '江 𠀀𠀁  江'));
  p.generate();
  assert.deepEqual(p.data.items.map(item => item.face), ['江', '𠀀𠀁']);
  p.setField(field('paste', '𠀀𠀁，南'));
  p.generate();
  assert.deepEqual(p.data.items.map(item => item.face), ['江', '𠀀𠀁', '南']);
});

test('学文章支持整篇带换行或逐段，可切语种、移除条目，并保存无标题文章', () => {
  const ctx = setup();
  const p = ctx.editor();
  p.switchSubject(event({ subject: 'article' }));
  p.setField(field('lang', 'en'));
  p.setField(field('paste', 'First\nSecond'));
  p.selectWhole({ detail: { value: true } });
  p.generate();
  assert.equal(p.data.items[0].text, 'First\nSecond');
  p.setField(field('paste', 'Again\nAgain'));
  p.selectWhole({ detail: { value: false } });
  p.generate();
  p.removeRow(event({ i: 2 }));
  p.save();
  assert.deepEqual(ctx.requests[0].data.batch.items, [{ text: 'First\nSecond' }, { text: 'Again' }]);
  assert.equal(ctx.requests[0].data.batch.lang, 'en');
});

test('识图可选图片、替换后移除，文字卡可只填英文', async () => {
  const ctx = setup();
  wx.chooseMedia = options => options.success({ tempFiles: [{ tempFilePath: 'photo' }] });
  wx.compressImage = options => options.success({ tempFilePath: options.src });
  wx.getFileSystemManager = () => ({ readFile: options => options.success({ data: 'abc=' }) });
  const p = ctx.editor();
  p.switchSubject(event({ subject: 'image' }));
  p.setField(field('title', '识图'));
  p.addRow();
  p.chooseImage(event({ i: 0 }));
  await new Promise(resolve => setImmediate(resolve));
  assert.match(ctx.requests[0].url, /\/api\/image$/);
  const id = ctx.requests[0].data.id;
  ctx.respond({ ok: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(p.data.items[0].img, id);
  p.removeImage(event({ i: 0 }));
  p.inputItem(event({ i: 0, field: 'extra' }, 'hello'));
  p.save();
  assert.deepEqual(ctx.requests[0].data.batch.items[0], { face: '', answer: '', extra: 'hello' });
});

test('403、离线或已删除都不能从旧缓存打开编辑表单', () => {
  const denied = setup([]);
  const blocked = denied.editor({ id: sample.id });
  blocked.save();
  assert.equal(blocked.data.state, 'blocked');
  assert.equal(denied.requests.length, 0);
  const ctx = setup();
  rc.saveBatch(rc.normalizeBatch(sample));
  const p = ctx.editor({ id: sample.id });
  ctx.requests.shift().fail();
  assert.equal(p.data.state, 'error');
  p.loadBatch();
  ctx.respond({ ok: false }, 404);
  p.save();
  assert.equal(p.data.state, 'gone');
  assert.equal(ctx.requests.length, 0);
});
