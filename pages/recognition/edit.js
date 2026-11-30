const rc = require('../../utils/recognition');
const auth = require('../../utils/auth');
const hanzi = require('../../utils/hanzi');
const { todayStr, uploadImage } = require('../../utils/homework');
const { toUploadable } = require('../../utils/image-file');

function hasContent(item) {
  return ['face', 'answer', 'extra', 'text', 'img'].some(field => (item[field] || '').trim());
}

Page({
  data: {
    state: 'loading', editing: false, busy: false, message: '',
    kinds: rc.KINDS, subject: 'hanzi', title: '', day: '', note: '', lang: 'zh',
    items: [], imgBase: rc.IMG_API, showPaste: false, paste: '', whole: false,
  },

  onLoad(options) {
    this.editId = options && options.id || '';
    this.id = this.editId || rc.newId();
    this.nextKey = 0;
    this.setData({ editing: !!this.editId, day: todayStr() });
    if (this.editId) wx.setNavigationBarTitle({ title: '修改识记批次' });
  },

  onShow() {
    // 再次显示时校验权限，拍照或切后台返回保留正在编辑的内容。
    auth.ensurePerm('recognition', allowed => {
      if (this.closed) return;
      const token = auth.getToken();
      if (!allowed || (this.token && this.token !== token)) {
        this.setData({ state: 'blocked', title: '', note: '', paste: '', items: [], message: '' });
        return;
      }
      this.token = token;
      if (this.data.state === 'ready' || this.fetching) return;
      if (this.editId) this.loadBatch();
      else this.setData({ state: 'ready' });
    });
  },

  onUnload() { this.closed = true; },

  loadBatch() {
    if (this.fetching) return;
    this.fetching = true;
    this.setData({ state: 'loading' });
    rc.fetchBatch(this.editId, (batch, error) => {
      this.fetching = false;
      if (this.closed || this.token !== auth.getToken() || this.data.state === 'blocked') return;
      if (!batch) {
        this.setData({ state: error === 'notfound' ? 'gone' : 'error' });
        return;
      }
      this.savedName = rc.titleOf(batch);
      this.setData({
        state: 'ready', title: batch.title, day: batch.day, note: batch.note,
        subject: batch.subject, lang: batch.lang || 'zh',
        items: batch.items.map(item => this.row(item)),
      });
    });
  },

  canEdit() {
    return !this.closed && this.data.state === 'ready' && !this.data.busy &&
      this.token === auth.getToken() && auth.hasPerm('recognition');
  },

  row(item) { return Object.assign({ key: ++this.nextKey }, item); },

  setField(e) {
    if (this.canEdit()) this.setData({ [e.currentTarget.dataset.field]: e.detail.value, message: '' });
  },

  switchSubject(e) {
    const subject = e.currentTarget.dataset.subject;
    if (!this.canEdit() || subject === this.data.subject) return;
    const change = () => this.setData({ subject, items: [], paste: '', showPaste: false, message: '' });
    if (!this.data.items.some(hasContent) && !this.data.paste.trim()) return change();
    wx.showModal({
      title: '更换学科', content: '更换后将清空当前条目，保留批次名称、日期和备注。',
      success: res => { if (res.confirm && this.canEdit()) change(); },
    });
  },

  addRow() {
    if (!this.canEdit()) return;
    if (this.data.items.length >= rc.ITEMS_MAX) return this.setData({ message: '每批最多 60 条' });
    const item = this.data.subject === 'article' ? { text: '' } : { face: '', answer: '', extra: '' };
    this.setData({ items: this.data.items.concat(this.row(item)), message: '' });
  },

  inputItem(e) {
    if (!this.canEdit()) return;
    const { i, field } = e.currentTarget.dataset;
    this.setData({ ['items[' + i + '].' + field]: e.detail.value, message: '' });
  },

  removeRow(e) {
    if (!this.canEdit()) return;
    const index = Number(e.currentTarget.dataset.i);
    this.setData({ items: this.data.items.filter((item, i) => i !== index), message: '' });
  },

  appendRows(added) {
    const existing = this.data.items.filter(hasContent);
    if (added.length + existing.length > rc.ITEMS_MAX) {
      this.setData({ message: '每批最多 60 条，当前还能添加 ' + (rc.ITEMS_MAX - existing.length) + ' 条' });
      return false;
    }
    if (!added.length) {
      this.setData({ message: '没有可添加的新条目' });
      return false;
    }
    this.setData({ items: existing.concat(added.map(item => this.row(item))), message: '' });
    return true;
  },

  onPickHanzi(e) {
    if (!this.canEdit() || this.data.subject !== 'hanzi') return;
    const known = new Set(this.data.items.map(item => (item.face || '').trim()));
    this.appendRows(e.detail.items.filter(item => !known.has(item.face)));
  },

  togglePaste() {
    if (this.canEdit()) this.setData({ showPaste: !this.data.showPaste });
  },

  selectWhole(e) { if (this.canEdit()) this.setData({ whole: e.detail.value }); },

  generate() {
    if (!this.canEdit()) return;
    const { subject, paste, items, whole } = this.data;
    let added;
    if (subject === 'article') {
      const lines = whole ? [paste] : paste.split(/\r?\n/);
      added = lines.map(line => line.trim()).filter(Boolean).map(text => ({ text }));
    } else {
      const known = new Set(items.map(item => (item.face || '').trim().toLowerCase()));
      const lines = subject === 'hanzi' ? rc.splitHanzi(paste) : paste.split(/\r?\n/);
      const useCards = subject === 'hanzi' && auth.hasPerm('chars');
      added = [];
      lines.forEach(line => {
        const face = line.trim();
        if (!face || known.has(face.toLowerCase())) return;
        known.add(face.toLowerCase());
        const card = useCards && hanzi.findCard(face);
        added.push({ face, answer: card ? card.pinyin[0] : '', extra: card ? card.word : '' });
      });
    }
    if (this.appendRows(added)) this.setData({ paste: '', showPaste: false });
  },

  chooseImage(e) {
    if (!this.canEdit()) return;
    const index = Number(e.currentTarget.dataset.i);
    this.setData({ busy: true, message: '' });
    wx.chooseMedia({
      count: 1, mediaType: ['image'], sizeType: ['compressed'],
      success: async res => {
        try {
          const dataUrl = await toUploadable(res.tempFiles[0].tempFilePath);
          if (this.closed || this.token !== auth.getToken()) return;
          const img = await new Promise((resolve, reject) => uploadImage(dataUrl, resolve, reject));
          if (this.closed || this.token !== auth.getToken()) return;
          this.setData({ ['items[' + index + '].img']: img });
        } catch (error) {
          if (!this.closed && this.token === auth.getToken()) this.setData({ message: error && error.message === 'pic-too-large'
            ? '图片太大，请选择较小的图片' : '上传图片失败，请重试' });
        } finally {
          if (!this.closed) this.setData({ busy: false });
        }
      },
      fail: err => this.setData({
        busy: false, message: /cancel/.test(err.errMsg || '') ? '' : '无法选择图片，请重试',
      }),
    });
  },

  removeImage(e) {
    if (this.canEdit()) this.setData({ ['items[' + e.currentTarget.dataset.i + '].img']: '' });
  },

  save() {
    if (!this.canEdit()) return;
    if (this.data.paste.trim()) {
      this.setData({ showPaste: true, message: '请先将批量输入添加到条目中，或清空输入框' });
      return;
    }
    const { subject, title, day, note, lang, items } = this.data;
    const batch = {
      id: this.id, title, day, subject, note,
      items: items.map(({ key, ...item }) => item),
    };
    if (subject === 'article') batch.lang = lang;
    const message = rc.validateDraft(batch);
    if (message) return this.setData({ message });
    this.setData({ busy: true, message: '' });
    rc.submitBatch(batch, (saved, error) => this.finish(saved, error, '已保存'));
  },

  deleteBatch() {
    if (!this.canEdit() || !this.editId) return;
    wx.showModal({
      title: '删除批次', content: '删除「' + this.savedName + '」及其中的全部条目？',
      confirmText: '删除', confirmColor: '#b63232',
      success: res => {
        if (!res.confirm || !this.canEdit()) return;
        this.setData({ busy: true, message: '' });
        rc.deleteBatch(this.editId, (ok, error) => this.finish(ok, error, '已删除'));
      },
    });
  },

  finish(ok, error, title) {
    if (this.closed || this.token !== auth.getToken()) return;
    if (!ok) return this.setData({ busy: false, message: error });
    wx.showToast({ title, icon: 'success' });
    this.back();
  },

  back() {
    wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/recognition/recognition?manage=1' }) });
  },
});
