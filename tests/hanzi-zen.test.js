const test = require('node:test');
const assert = require('node:assert/strict');
const hz = require('../utils/hanzi');

let page;
global.Page = definition => { page = definition; };
require('../pages/hanzi/zen');

function openZen(group, hidden, { perms = ['chars'], progress = [], dataset } = {}) {
  const family = dataset ? 'lesson-test' : 'test-family';
  const storage = new Map([['mora-auth-token', 'test-token'], ['mora-auth-family', family]]);
  if (dataset) storage.set('mora-hanzi-dataset-v1', { family, updatedAt: 1, data: dataset });
  global.wx = {
    getStorageSync: k => storage.get(k),
    setStorageSync: (k, v) => storage.set(k, v),
    getWindowInfo: () => ({ statusBarHeight: 42, pixelRatio: 2 }),
    setNavigationBarTitle() {},
    request(req) {
      if (req.url.includes('/api/hanzi-stroke?')) {
        req.success({ statusCode: 200, data: { ok: true, data: null } });
        return;
      }
      if (req.url.includes('/api/progress')) {
        progress.push(req);
        return;
      }
      assert.match(req.url, /\/api\/perms\?/);
      req.success({ statusCode: 200, data: { ok: true, perms } });
    },
  };
  if (hidden) hz.togglePinyinHidden();
  const instance = {
    ...page, data: { ...page.data },
    setData(patch) { Object.assign(this.data, patch); },
  };
  instance.onLoad({ g: encodeURIComponent(group) });
  return instance;
}

test('专注学习从本组首字开始，展开仅对本张生效，滑动和按钮均按组序循环', () => {
  const zen = openZen('body', true);
  assert.equal(zen.data.item.char, '口');
  assert.equal(zen.data.total, 7);
  assert.equal(zen.data.pinyinHidden, true);
  assert.equal(zen.data.pinyinRevealed, false);
  zen.onToggleCardPinyin();
  assert.equal(zen.data.pinyinRevealed, true);
  assert.equal(hz.isPinyinHidden(), true);
  zen.onTouchStart({ touches: [{ clientX: 240, clientY: 300 }] });
  zen.onTouchEnd({ changedTouches: [{ clientX: 100, clientY: 302 }] });
  assert.equal(zen.data.item.char, '耳');
  assert.equal(zen.data.pinyinRevealed, false);
  zen.onPrev();
  assert.equal(zen.data.item.char, '口');
  assert.equal(zen.data.pinyinRevealed, false);
  zen.onPrev();
  assert.equal(zen.data.item.char, '心');
  zen.onNext();
  assert.equal(zen.data.pos, 1);

  zen.onTouchStart({ touches: [{ clientX: 200, clientY: 300 }] });
  zen.onTouchEnd({ changedTouches: [{ clientX: 140, clientY: 140 }] });
  assert.equal(zen.data.item.char, '口', '纵向滚动笔顺时不翻卡');
});

test('同向连续翻卡重播动画，离场卡保留旧字，未展开的拼音也不在离场时出现', () => {
  const zen = openZen('body', true);
  assert.equal(zen.data.statusBarH, 42);
  assert.equal(zen.data.prev, null);
  const initialSeq = zen.data.seq;
  zen.onNext();
  assert.deepEqual([zen.data.dir, zen.data.prev.char, zen.data.item.char], ['l', '口', '耳']);
  assert.ok(!zen.data.prev.py);
  assert.equal(zen.data.seq, initialSeq + 1);
  zen.onNext();
  assert.deepEqual([zen.data.dir, zen.data.prev.char, zen.data.item.char], ['l', '耳', '目']);
  assert.equal(zen.data.seq, initialSeq + 2);
  zen.onPrev();
  assert.deepEqual([zen.data.dir, zen.data.prev.char, zen.data.item.char], ['r', '目', '耳']);
});

test('专注模式可退出到上一页，直接进入时回到识字首页', () => {
  const zen = openZen('plant', false);
  let back, fallback;
  wx.navigateBack = options => { back = options; };
  wx.reLaunch = options => { fallback = options.url; };
  zen.onClose();
  assert.ok(back);
  assert.equal(fallback, undefined);
  back.fail();
  assert.equal(fallback, '/pages/hanzi/hanzi');
});

test('全局显示拼音时进入专注学习直接可读，未开通识字时不加载卡片', () => {
  const zen = openZen('plant', false);
  assert.equal(zen.data.item.char, '花');
  assert.deepEqual([zen.data.item.py, zen.data.item.sm, zen.data.item.md, zen.data.item.fn],
    ['huā', 'h', 'u', 'ā']);
  assert.equal(zen.data.pinyinHidden, false);
  zen.onNext();
  assert.equal(zen.data.pinyinHidden, false);
  const blocked = openZen('plant', false, { perms: [] });
  assert.equal(blocked.data.item, null);
  assert.equal(blocked.data.total, 0);
  assert.match(blocked.data.status, /未开通/);
});

test('Zen 登记按汉字跨组共享；同步晚于换卡时，更新当前卡星标并保留拼音展示', () => {
  const groups = [['a', '第一组', ['乐', '音']], ['b', '第二组', ['乐']]];
  const chars = [
    ['乐', ['lè', 'l', '', 'è'], '快乐', 'a'],
    ['音', ['yīn', 'y', '', 'īn'], '', 'a'],
    ['乐', ['yuè', 'y', 'ü', 'è'], '音乐', 'b'],
  ];
  const progress = [];
  const zen = openZen(hz.ALL_KEY, true, { progress, dataset: { groups, chars } });
  const initialSync = progress.shift();
  zen.onToggleMaster();
  assert.equal(zen.data.item.mastered, true);
  assert.equal(progress.shift().data.items[0].itemKey, '乐');
  assert.equal(Object.hasOwn(zen.data, 'masteredCount'), false);
  zen.onNext();
  assert.equal(zen.data.item.mastered, false);
  zen.onToggleCardPinyin();
  initialSync.success({statusCode: 200, data: {ok: true, items: [
    {module: 'chars', itemKey: '音', mastered: 1, updatedAt: 10},
  ]}});
  assert.equal(zen.data.item.mastered, true);
  assert.equal(zen.data.pinyinRevealed, true);
  zen.onNext();
  assert.deepEqual([zen.data.item.word, zen.data.item.mastered], ['音乐', true]);
  zen.onToggleMaster();
  assert.deepEqual([zen.data.item.word, zen.data.item.mastered], ['音乐', false]);
  zen.onNext();
  assert.deepEqual([zen.data.item.word, zen.data.item.mastered], ['快乐', false]);
});

test('旧版已掌握数据可取消；离线上报后收到旧星标仍保留取消并补传', () => {
  const progress = [];
  const zen = openZen('body', false, { progress });
  const pendingSync = progress.shift();
  wx.setStorageSync('mora-hanzi-mastered-v1', ['口']);
  zen.onShow();
  assert.equal(zen.data.item.mastered, true);
  assert.equal(hz.localItems()[0].mastered, 1);
  zen.onToggleMaster();
  const cleared = progress.shift().data.items[0];
  assert.equal(cleared.mastered, 0);
  assert.equal(cleared.module, 'chars');
  assert.equal(zen.data.item.mastered, false);
  const stale = { ...cleared, mastered: 1, updatedAt: cleared.updatedAt - 1 };
  pendingSync.success({ statusCode: 200, data: { ok: true, items: [stale] } });
  assert.equal(zen.data.item.mastered, false);
  assert.deepEqual(progress.shift().data.items, [cleared]);

  hz.syncMastered();
  progress.shift().success({ statusCode: 200, data: { ok: true, items: [cleared] } });
  assert.equal(progress.length, 0, '两端版本相同后无需补传');
});
