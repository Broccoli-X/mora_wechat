const test = require('node:test');
const assert = require('node:assert/strict');
const hz = require('../utils/hanzi');

function page(name) {
  let definition;
  global.Page = value => { definition = value; };
  const file = require.resolve('../pages/' + name);
  delete require.cache[file];
  require(file);
  return { ...definition, data: { ...definition.data }, setData(data) { Object.assign(this.data, data); } };
}

function setup() {
  const storage = new Map([['mora-auth-token', 'test-token'], ['mora-auth-family', 'test']]);
  const requests = [];
  const navigation = [];
  global.wx = {
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    request: req => requests.push(req),
    navigateTo: ({ url }) => navigation.push(url),
    setNavigationBarTitle() {},
  };
  return { requests, navigation };
}

test('在分组和首页切换拼音后，返回和重新打开识字卡片都沿用同一设置', () => {
  setup();
  const home = page('hanzi/hanzi');
  home.onShow();
  assert.equal(home.data.pinyinHidden, false);
  home.onTogglePinyin();
  home.onSearchInput({ detail: { value: '花' } });
  assert.equal(home.data.pinyinHidden, true);
  assert.equal(home.data.searchResult.char, '花');

  const study = page('hanzi/study');
  study.render('plant');
  assert.equal(study.data.pinyinHidden, true);
  const detail = page('hanzi/detail');
  detail.cards = hz.scopeCards('plant');
  detail.applyStrokes = () => {};
  detail.render(0);
  assert.equal(detail.data.pinyinHidden, true);
  detail.onToggleCardPinyin();
  assert.equal(detail.data.pinyinRevealed, true);
  detail.onNext();
  assert.equal(detail.data.pinyinRevealed, false);
  assert.equal(hz.isPinyinHidden(), true);
  const reopened = page('hanzi/hanzi');
  reopened.onShow();
  assert.equal(reopened.data.pinyinHidden, true);
  study.onTogglePinyin();
  home.onShow();
  assert.equal(home.data.pinyinHidden, false);
});

test('首页只对开通汉字维护的家庭展示录入，分组和全库各自进入对应的 Zen 范围', () => {
  const { navigation, requests } = setup();
  const home = page('hanzi/hanzi');
  function openWith(perms) {
    requests.length = 0;
    home.onShow();
    requests.shift().success({ statusCode: 200, data: { ok: true, perms } });
  }
  openWith(['chars']);
  assert.equal(home.data.canEnterChars, false);
  home.onEnterChars();
  assert.deepEqual(navigation, []);
  openWith(['chars', 'hanzi_edit']);
  assert.equal(home.data.canEnterChars, true);
  home.onEnterChars();
  const study = page('hanzi/study');
  for (const key of ['plant', hz.ALL_KEY]) {
    study.render(key);
    study.onStartZen();
  }
  assert.deepEqual(navigation, ['/pages/hanzi/entry', '/pages/hanzi/zen?g=plant', '/pages/hanzi/zen?g=__all']);
});

test('仅有汉字维护权限的家长也能从「我的」进入录入页', () => {
  const { requests, navigation } = setup();
  const mine = page('mine/mine');
  mine.onShow();
  requests.shift().success({ statusCode: 200, data: { ok: true, perms: ['hanzi_edit'] } });
  assert.equal(mine.data.mtAllowed, true);
  assert.equal(mine.data.hanziEditAllowed, true);
  mine.goHanziEntry();
  assert.deepEqual(navigation, ['/pages/hanzi/entry']);
  mine.onShow();
  requests.shift().success({ statusCode: 200, data: { ok: true, perms: ['chars'] } });
  assert.equal(mine.data.mtAllowed, false);
  assert.equal(mine.data.hanziEditAllowed, false);
});
