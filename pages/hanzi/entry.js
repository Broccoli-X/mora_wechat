const auth = require('../../utils/auth');
const hz = require('../../utils/hanzi');
const { pinyin } = require('../../utils/vendor/pinyin-pro-3.29.3/index');

const HAN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u{20000}-\u{323af}]/u;
const SYLLABLE = /^[a-züāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜêńňǹḿ\u0300-\u030c]+$/i;

function draftOf(char, known) {
  const options = pinyin(char, { multiple: true, type: 'array' });
  const readings = options.filter(value => SYLLABLE.test(value));
  return {
    char,
    full: (known && known[1][0]) || readings[0] || '',
    word: (known && known[2]) || '',
    readings: readings.length > 1 ? readings.join(' / ') : '',
  };
}

Page({
  data: {
    loading: true, blocked: false, loadError: false, saving: false,
    groupNames: [], groupIndex: 0, newGroup: false, groupName: '',
    text: '', rows: [], skipped: '', message: '',
  },

  onLoad(options) {
    this.loadId = 0;
    this.requestedGroup = options && options.g ? decodeURIComponent(options.g) : '';
  },

  onShow() {
    auth.ensurePerm('hanzi_edit', allowed => {
      const family = auth.getFamily();
      if (!allowed || (this.family && this.family !== family)) {
        this.loadId++;
        this.snapshot = null;
        this.drafts = null;
        this.targetKey = '';
        this.setData({ text: '', groupName: '', rows: [], skipped: '', message: '' });
      }
      this.family = family;
      this.setData({ blocked: !allowed, loading: allowed });
      if (allowed) this.reload();
    });
  },

  reload() {
    const loadId = ++this.loadId;
    this.setData({ loading: true, loadError: false });
    hz.fetchDataset((_, snapshot) => {
      if (this.loadId !== loadId) return;
      if (!snapshot) {
        this.snapshot = null;
        this.setData({ loading: false, loadError: true });
        return;
      }
      this.openSnapshot(snapshot);
    });
  },

  openSnapshot(snapshot) {
    this.snapshot = snapshot;
    if (!this.drafts) this.drafts = new Map();
    const groups = snapshot.data.groups;
    const key = this.targetKey || this.requestedGroup;
    let index = groups.findIndex(g => g[0] === key);
    if (this.data.newGroup || !groups.length) index = groups.length;
    else if (index < 0 && !key) index = 0;
    this.targetKey = groups[index] ? groups[index][0] : '';
    this.setData({
      groupNames: groups.map(g => g[1]).concat('＋ 新建分组'),
      groupIndex: index, newGroup: index === groups.length, loading: false, loadError: false,
    });
    this.preview();
  },

  selectGroup(e) {
    const index = Number(e.detail.value);
    const group = this.snapshot.data.groups[index];
    this.targetKey = group ? group[0] : '';
    this.setData({ groupIndex: index, newGroup: !group, message: '' });
    this.preview();
  },

  inputGroupName(e) { this.setData({ groupName: e.detail.value, message: '' }); },

  inputText(e) {
    this.setData({ text: e.detail.value, message: '' });
    this.preview();
  },

  preview() {
    const data = this.snapshot.data;
    const group = data.groups[this.data.groupIndex];
    const existing = new Set(group ? group[2] : []);
    const chars = new Set(Array.from(this.data.text).filter(char => HAN.test(char)));
    const skipped = [], rows = [];
    for (const char of chars) {
      if (existing.has(char)) { skipped.push(char); continue; }
      if (!this.drafts.has(char)) {
        this.drafts.set(char, draftOf(char, data.chars.find(r => r[0] === char)));
      }
      rows.push(this.drafts.get(char));
    }
    this.setData({ rows, skipped: skipped.join('、') });
  },

  inputRow(e) {
    const { i, field } = e.currentTarget.dataset;
    const row = this.data.rows[i];
    const next = { ...row, [field]: e.detail.value };
    this.drafts.set(row.char, next);
    this.setData({ ['rows[' + i + '].' + field]: e.detail.value, message: '' });
  },

  save() {
    if (this.data.saving || !this.snapshot || this.data.blocked || !this.data.rows.length) return;
    const { rows, newGroup } = this.data;
    const base = this.snapshot.data;
    const name = this.data.groupName.trim();
    const target = base.groups[this.data.groupIndex];
    if (!newGroup && !target) { this.setData({ message: '请选择分组' }); return; }
    if (newGroup && !name) { this.setData({ message: '请输入分组名称' }); return; }
    if (newGroup && base.groups.some(g => g[1] === name)) {
      this.setData({ message: '已有同名分组，请从列表中选择' }); return;
    }
    const invalid = rows.filter(row => !SYLLABLE.test(row.full.trim()));
    if (invalid.length) {
      this.setData({ message: '请填写或核对「' + invalid.map(row => row.char).join('、') + '」的拼音' }); return;
    }
    const key = newGroup ? 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8) : target[0];
    const cards = rows.map(row => [row.char, hz.splitPinyin(row.full), row.word.trim(), key]);
    const added = cards.map(row => row[0]);
    const groups = newGroup ? base.groups.concat([[key, name, added]]) : base.groups.map(g =>
      g[0] === key ? [key, g[1], g[2].concat(added)] : g);
    this.setData({ saving: true, message: '' });
    hz.saveDataset(this.snapshot, { ...base, groups, chars: base.chars.concat(cards) }, (status, next) => {
      this.setData({ saving: false });
      if (status === 409 || status === 'unconfirmed') {
        const message = status === 409 ? '字库已更新，请核对分组和待录入的汉字后再保存'
          : '服务器未确认保存版本，请核对重新读取的字库';
        this.setData({ message });
        this.reload();
        return;
      }
      if (status === 403) {
        this.setData({ blocked: true }); return;
      }
      if (status) {
        this.setData({ message: '保存失败，请检查网络后重试' }); return;
      }
      this.loadId++; // 保存期间发起的读取可能仍指向旧版本。
      this.drafts.clear();
      this.targetKey = key;
      this.setData({ text: '', newGroup: false, groupName: '',
        message: '已向「' + (newGroup ? name : target[1]) + '」添加 ' + added.length + ' 张字卡' });
      this.openSnapshot(next);
    });
  },
});
