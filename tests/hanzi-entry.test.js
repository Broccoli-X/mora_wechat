const test = require('node:test');
const assert = require('node:assert/strict');

function setup(perms = ['hanzi_edit']) {
  const requests = [];
  const storage = new Map([['mora-auth-token', 'token'], ['mora-auth-family', 'family']]);
  global.wx = {
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    request: options => requests.push(options),
  };
  delete require.cache[require.resolve('../utils/hanzi')];
  delete require.cache[require.resolve('../pages/hanzi/entry')];
  let page;
  global.Page = config => { page = config; };
  require('../pages/hanzi/entry');
  page.setData = function(changes) {
    for (const [key, value] of Object.entries(changes)) {
      const path = key.match(/^rows\[(\d+)\]\.(full|word)$/);
      if (path) this.data.rows[path[1]][path[2]] = value;
      else this.data[key] = value;
    }
  };
  page.onLoad({});
  page.onShow();
  requests.shift().success({ statusCode: 200, data: { ok: true, perms } });
  function respond(data, statusCode = 200) {
    requests.shift().success({ statusCode, data });
  }
  return { page, requests, respond, storage };
}

test('空库选新组批量录入，自动拆字、标音，可更正多音字并同步到卡片', () => {
  const { page, requests, respond } = setup();
  respond({ ok: true, data: null, updatedAt: 0 });
  page.selectGroup({ detail: { value: page.data.groupNames.length - 1 } });
  page.inputGroupName({ detail: { value: '我的词语' } });
  page.inputText({ detail: { value: '重重！阳123' } });
  assert.deepEqual(page.data.rows.map(r => r.char), ['重', '阳']);
  assert.match(page.data.rows[0].readings, /chóng/);
  for (const [field, value] of [['full', 'chóng'], ['word', '重复']]) {
    page.inputRow({ currentTarget: { dataset: { i: 0, field } }, detail: { value } });
  }
  page.save();
  page.save();
  assert.equal(requests.length, 1);
  const { method, data } = requests[0];
  assert.equal(method, 'PUT');
  assert.equal(data.expectedUpdatedAt, 0);
  const target = data.data.groups.at(-1);
  assert.deepEqual(target.slice(1), ['我的词语', ['重', '阳']]);
  assert.deepEqual(data.data.chars.at(-2), ['重', ['chóng', 'ch', '', 'óng'], '重复', target[0]]);
  assert.ok(data.data.chars.length > 190);
  respond({ ok: true, updatedAt: 5 });
  const hz = require('../utils/hanzi');
  assert.equal(hz.currentDataset().updatedAt, 5);
  assert.equal(hz.scopeCards(target[0])[0].pinyin[0], 'chóng');
  assert.equal(page.data.text, '');
  assert.equal(page.data.groupNames[page.data.groupIndex], '我的词语');
});

test('并发冲突载入最新字库，保留输入，跳过组内新增重复字，重试使用新版本', () => {
  const { page, requests, respond } = setup();
  const data = { groups: [['a', '一课', ['一']], ['b', '二课', []]],
    chars: [['一', ['yī','y','','ī'], '', 'a']] };
  respond({ ok: true, data, updatedAt: 4 });
  page.selectGroup({ detail: { value: 1 } });
  page.inputText({ detail: { value: '一重' } });
  page.inputRow({ currentTarget: { dataset: { i: 1, field: 'full' } }, detail: { value: 'chóng' } });
  page.save();
  assert.equal(requests[0].data.expectedUpdatedAt, 4);
  respond({ ok: false, error: 'stale' }, 409);
  assert.equal(page.data.loading, true);
  const latest = { groups: [data.groups[0], ['b', '二课', ['一']]],
    chars: data.chars.concat([['一', ['yī','y','','ī'], '', 'b']]) };
  respond({ ok: true, data: latest, updatedAt: 6 });
  assert.equal(page.data.skipped, '一');
  assert.deepEqual(page.data.rows.map(r => [r.char, r.full]), [['重', 'chóng']]);
  page.save();
  assert.equal(requests[0].data.expectedUpdatedAt, 6);
  assert.deepEqual(requests[0].data.data.groups[1][2], ['一', '重']);
  requests.shift().fail();
  assert.equal(page.data.saving, false);
  assert.match(page.data.message, /重试/);
  assert.equal(page.data.rows.length, 1);
});

test('无录入权限、保存返回 403 或换家庭时不会写入字库缓存', () => {
  const denied = setup(['chars']);
  assert.equal(denied.page.data.blocked, true);
  assert.equal(denied.requests.length, 0);
  for (const changeFamily of [false, true]) {
    const { page, storage, respond } = setup();
    respond({ ok: true, data: null, updatedAt: 0 });
    page.inputText({ detail: { value: '和' } });
    page.save();
    if (changeFamily) storage.set('mora-auth-family', 'other');
    respond({ ok: changeFamily, updatedAt: 9 }, changeFamily ? 200 : 403);
    assert.equal(page.data.blocked, !changeFamily);
    assert.equal(storage.get('mora-hanzi-dataset-v1'), undefined);
  }
});

test('晚到的读取不会覆盖刚保存的分组，缺少确认版本时保留草稿并重新读取', () => {
  const { page, requests, respond } = setup();
  const empty = { ok: true, data: null, updatedAt: 0 };
  respond(empty);
  page.inputText({ detail: { value: '湖' } });
  page.save();
  const put = requests.shift();
  page.reload();
  put.success({ statusCode: 200, data: { ok: true, updatedAt: 8 } });
  respond(empty);
  assert.equal(page.snapshot.updatedAt, 8);
  assert.ok(page.snapshot.data.groups[0][2].includes('湖'));
  page.inputText({ detail: { value: '滨' } });
  page.save();
  respond({ ok: true });
  assert.equal(page.data.loading, true);
  assert.equal(page.data.text, '滨');
  respond({ ok: true, data: page.snapshot.data, updatedAt: 8 });
  assert.equal(page.snapshot.updatedAt, 8);
  assert.match(page.data.message, /未确认/);
  assert.equal(page.data.rows[0].char, '滨');
});
