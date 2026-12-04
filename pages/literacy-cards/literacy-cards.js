const auth = require('../../utils/auth');
const { pinyin } = require('../../utils/vendor/pinyin-pro-3.29.3/index');
const API = 'https://www.tcued.com/api/literacy-cards';
const GRADES = ['全部年级', '一年级', '二年级', '三年级', '四年级', '五年级', '六年级'];
const TERMS = ['全部册别', '上册', '下册'];
const PAGE_SIZE = 72;
const COLORS = ['orange', 'blue', 'teal', 'rose', 'violet'];
const GROUP_COLORS = new Map([
  ['一类字', 'orange'], ['二类字', 'blue'], ['识字表', 'violet'], ['多音字复现', 'rose'],
  ['基本字表', 'teal'], ['字表一', 'violet'], ['字表二', 'teal'],
]);
const GROUP_LABELS = new Map([['一类字', '会认会写'], ['二类字', '会认']]);

Page({
  data: {
    grades: GRADES, terms: TERMS, grade: 0, term: 0,
    options: [], selected: 0, title: '', source: '', note: '',
    keyword: '', showPinyin: true, groups: [], loading: true, message: '',
    strokeChar: '', strokePinyin: '',
  },

  onShow() { this.load(); },
  onPullDownRefresh() { this.load(() => wx.stopPullDownRefresh()); },
  onUnload() { this.loadSeq = (this.loadSeq || 0) + 1; },

  load(done) {
    const seq = this.loadSeq = (this.loadSeq || 0) + 1;
    const token = auth.getToken();
    const family = auth.getFamily();
    const current = () => seq === this.loadSeq && token === auth.getToken() && family === auth.getFamily();
    const finish = () => { if (done) done(); };
    const failed = message => {
      if (current()) {
        this.catalog = [];
        this.renderOptions();
        this.setData({ loading: false, message, strokeChar: '' });
      }
    };
    this.setData({ loading: true, message: '', strokeChar: '' });
    if (!token) {
      failed('请先登录。');
      auth.ensure();
      finish();
      return;
    }
    auth.ensurePerm('literacy_cards', allowed => {
      if (!current()) { finish(); return; }
      if (!allowed) {
        failed('本家庭未开通识字分类卡。');
        finish();
        return;
      }
      wx.request({
        url: API + '?token=' + encodeURIComponent(token),
        method: 'GET',
        success: ({ statusCode, data }) => {
          if (!current()) return;
          if (statusCode === 401 || data?.error === 'password change required') {
            failed('请重新登录。');
            auth.on401();
          } else if (statusCode === 200 && data?.ok && Array.isArray(data.references) && Array.isArray(data.data)) {
            this.catalog = [...data.references, ...data.data];
            this.renderOptions(this.data.options[this.data.selected]?.index);
            this.setData({ loading: false });
          } else {
            failed(statusCode === 403 ? '本家庭未开通识字分类卡。' : '字表暂时无法加载，请下拉重试。');
          }
        },
        fail: () => failed('网络连接失败，请下拉重试。'),
        complete: finish,
      });
    });
  },

  renderOptions(preferred) {
    const { grade, term } = this.data;
    const options = (this.catalog || []).flatMap((item, index) => {
      if ((grade && grade !== item.grade) || (term && TERMS[term] !== item.term)) return [];
      return [{ index, title: item.title }];
    });
    const selected = Math.max(0, options.findIndex(option => option.index === preferred));
    this.setData({ options, selected, keyword: '' });
    this.groupPages = {};
    this.renderGroups();
  },

  renderGroups() {
    const option = this.data.options[this.data.selected];
    const item = option && this.catalog[option.index];
    const search = new Set(this.data.keyword.replace(/\s+/g, ''));
    const groups = item ? item.groups.flatMap(({ name, chars, note }, index) => {
      const charsInScope = Array.from(chars).filter(char => !search.size || search.has(char));
      if (!charsInScope.length) return [];
      const pageCount = Math.ceil(charsInScope.length / PAGE_SIZE);
      const page = Math.min(this.groupPages[index] || 0, pageCount - 1);
      const cards = charsInScope.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
        .map(char => ({ char, pinyin: pinyin(char, { nonZh: 'removed' }) }));
      return [{ index, name, cards, page, pageCount,
        color: GROUP_COLORS.get(name) || COLORS[index % COLORS.length],
        summary: [GROUP_LABELS.get(name), note, charsInScope.length + ' 字'].filter(Boolean).join(' · '),
      }];
    }) : [];
    this.setData({ groups, title: item?.title || '', source: item?.source || '', note: item?.note || '' });
  },

  changeGrade(e) { this.changeFilter('grade', e.detail.value); },
  changeTerm(e) { this.changeFilter('term', e.detail.value); },
  changeFilter(key, value) {
    const preferred = this.data.options[this.data.selected]?.index;
    this.setData({ [key]: Number(value) });
    this.renderOptions(preferred);
  },
  changeSet(e) {
    this.setData({ selected: Number(e.detail.value), keyword: '' });
    this.groupPages = {};
    this.renderGroups();
  },
  search(e) {
    this.setData({ keyword: e.detail.value });
    this.groupPages = {};
    this.renderGroups();
  },
  changePage(e) {
    const { index, step } = e.currentTarget.dataset;
    const group = this.data.groups.find(group => group.index === index);
    if (!group) return;
    const page = group.page + step;
    if (page < 0 || page >= group.pageCount) return;
    this.groupPages[index] = page;
    this.renderGroups();
  },
  togglePinyin(e) { this.setData({ showPinyin: e.detail.value }); },
  openStroke(e) {
    const { char, py } = e.currentTarget.dataset;
    if (!char || this.data.strokeChar) return;
    this.setData({ strokeChar: char, strokePinyin: pinyin(char, { multiple: true, nonZh: 'removed' }) || py });
  },
  closeStroke() { this.setData({ strokeChar: '', strokePinyin: '' }); },
});
