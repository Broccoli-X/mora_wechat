const test = require('node:test');
const assert = require('node:assert/strict');
const poems = require('../utils/poems');

function setup(perms = ['chars', 'reading', 'poems'], items = []) {
  const storage = new Map([
    ['mora-auth-token', 'session'], ['mora-auth-family', 'family'],
    ['mora-auth-perms', JSON.stringify(perms)],
  ]);
  const requests = [];
  global.wx = {
    getStorageSync: k => storage.get(k), setStorageSync: (k, v) => storage.set(k, v),
    request: opts => requests.push(opts), showToast() {},
  };
  let component;
  global.Component = def => { component = def; };
  const picker = require.resolve('../pages/recognition/hanzi-picker/hanzi-picker');
  delete require.cache[picker];
  require(picker);
  const state = {
    ...component.methods, data: { ...component.data, items },
    setData(values) { Object.assign(this.data, values); },
    triggerEvent(event, detail) { this.event = { event, detail }; },
  };
  const click = face => {
    const i = state.data.choices.findIndex(item => item.face === face);
    assert.notEqual(i, -1);
    state.toggleChoice({ currentTarget: { dataset: { i } } });
  };
  const reply = (request, data) => request.success({ statusCode: 200, data: { ok: true, ...data } });
  return { state, requests, storage, click, reply };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('跨来源选字保留勾选，使用语境读音，跨组去重，已在批次内的字不可重复加入', async () => {
  const { state, requests, click, reply } = setup(undefined, [{ face: '一', answer: 'yī', extra: '' }]);
  state.open();
  reply(requests.shift(), { data: null, updatedAt: 0 });
  await tick();
  assert.equal(state.data.choices.find(i => i.face === '一').disabled, true);
  click('二');

  const pending = state.loadSource('reading');
  reply(requests.shift(), { data: [{ id: 'lesson', revision: 1, title: '音乐', grade: 1, volume: '上册' }] });
  await tick();
  reply(requests.shift(), { data: { id: 'lesson', revision: 1, title: '音乐', pinyin: 'yīn yuè',
    paragraphs: [{ text: '乐！一𠮷二', pinyin: 'lè yī jí èr' }] } });
  await pending;
  assert.deepEqual(state.data.choices.filter(i => i.face === '乐').map(i => i.answer), ['yuè', 'lè']);
  assert.equal(state.data.choices.some(i => i.face === '！'), false);
  assert.equal(state.data.choices.find(i => i.face === '𠮷').answer, 'jí');
  click('𠮷');
  assert.equal(state.data.choices.find(i => i.face === '二').checked, true);
  click('乐');
  assert.equal(state.data.choices.filter(i => i.face === '乐')[1].disabled, true);

  const poem = state.loadSource('poems');
  reply(requests.shift(), { data: null, updatedAt: 0 });
  await poem;
  assert.equal(state.data.choices.filter(i => i.face === '鹅').length, 1);
  click('鹅');
  state.confirm();
  assert.deepEqual(state.event, { event: 'add', detail: { items: [
    { face: '二', answer: 'èr', extra: '' },
    { face: '𠮷', answer: 'jí', extra: '' },
    { face: '乐', answer: 'yuè', extra: '' },
    { face: '鹅', answer: 'é', extra: '' },
  ] } });
  assert.equal(state.data.opened, false);
});

test('切换来源和关闭后，迟到的文章响应不会覆盖古诗或恢复已取消的选择', async () => {
  const { state, requests, click, reply } = setup(['reading', 'poems']);
  state.open();
  assert.deepEqual(state.data.sources.map(s => s.key), ['reading', 'poems']);
  const reading = requests.shift();
  const pending = state.loadSource('poems');
  reply(requests.shift(), { data: null });
  await pending;
  reply(reading, { data: [] });
  await tick();
  assert.equal(state.data.source, 'poems');
  click('鹅');
  state.close();
  state.open();
  assert.equal(state.data.selectedCount, 0);
  assert.equal(state.event, undefined);
});

test('同设备切换家庭后，旧诗库缓存和旧请求均不能覆盖新家庭诗库', () => {
  const { requests, storage, reply } = setup();
  const old = [{ ...poems.SEED[0], t: '旧诗' }];
  poems.refreshContent(() => {});
  reply(requests.shift(), { data: old, updatedAt: 500 });
  assert.equal(poems.dataset()[0].t, '旧诗');
  poems.refreshContent(() => {});
  storage.set('mora-auth-family', 'new');
  storage.set('mora-auth-token', 'new-session');
  assert.equal(poems.dataset(), poems.SEED);
  reply(requests.shift(), { data: old, updatedAt: 501 });
  assert.equal(poems.dataset(), poems.SEED);
  poems.refreshContent(() => {});
  reply(requests.shift(), { data: [{ ...old[0], t: '新诗' }], updatedAt: 1 });
  assert.equal(poems.dataset()[0].t, '新诗');
});

test('长课文的选字候选分屏展示，翻页仍可取消前页所选', async () => {
  const { state, click, requests, reply } = setup(['reading']);
  state.open();
  const text = Array.from({ length: 130 }, (_, i) => String.fromCodePoint(0x4e00 + i)).join('');
  reply(requests.shift(), { data: [{ id: 'long', revision: 1, title: '一', grade: 1, volume: '上册' }] });
  await tick();
  reply(requests.shift(), { data: { id: 'long', revision: 1, title: '一', paragraphs: [{ text }] } });
  await tick();
  assert.equal(state.data.pages, 3);
  assert.equal(state.data.choices.length, 60);
  click('一');
  state.turnPage({ currentTarget: { dataset: { step: 1 } } });
  click(text[61]);
  state.turnPage({ currentTarget: { dataset: { step: -1 } } });
  assert.equal(state.data.choices[0].checked, true);
  click('一');
  state.confirm();
  assert.deepEqual(state.event.detail.items.map(row => row.face), [text[61]]);
});
