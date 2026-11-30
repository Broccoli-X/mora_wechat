const auth = require('../../../utils/auth');
const hanzi = require('../../../utils/hanzi');
const poems = require('../../../utils/poems');
const reading = require('../../../utils/reading');
const { ITEMS_MAX, HANZI_CHAR_RE } = require('../../../utils/recognition');

const PAGE_SIZE = 60;
const SOURCES = [
  { key: 'chars', name: '识字卡片' },
  { key: 'reading', name: '文章' },
  { key: 'poems', name: '古诗' },
];

async function loadGroups(source) {
  if (source === 'chars') {
    await new Promise(resolve => hanzi.fetchDataset(resolve));
    return hanzi.viewIndex().GROUPS.map(group => ({ name: group.name, cards: group.cards }));
  }
  if (source === 'poems') {
    await new Promise(resolve => poems.refreshContent(resolve));
    return poems.dataset().map(poem => ({ name: poem.t + ' · ' + poem.c[0], poem }));
  }
  let list;
  try {
    list = await reading.refreshList();
  } catch (e) {
    list = reading.list();
    if (!list || e.status === 401 || e.status === 403) throw e;
  }
  return list.map(a => ({ name: a.title + ' · ' + reading.caption(a), brief: a }));
}

// 读音跟随所选课文或诗句。只有字卡读音相符时才借用其组词。
async function loadCandidates(group) {
  let items;
  if (group.cards) {
    items = group.cards.map(c => ({ face: c.char, answer: c.pinyin[0], extra: c.word || '' }));
  } else {
    let lines;
    if (group.poem) {
      const p = group.poem;
      lines = [[p.t, p.tp], [p.p, p.pp], ...p.c.map((line, i) => [line, p.y[i]])];
    } else {
      const a = await reading.article(group.brief.id, group.brief.revision);
      lines = [[a.title, a.pinyin], ...a.paragraphs.map(p => [p.text, p.pinyin])];
    }
    const cards = auth.hasPerm('chars') ? hanzi.viewIndex().firstByChar : null;
    items = [];
    for (const [text, pinyin] of lines) {
      for (const token of reading.splitText(text, pinyin)) {
        if (!token.isHan) continue;
        const card = cards && cards.get(token.char);
        const cardPinyin = card && card.pinyin[0];
        const answer = token.pinyin || cardPinyin || '';
        const extra = card && answer === cardPinyin ? card.word : '';
        items.push({ face: token.char, answer, extra: extra || '' });
      }
    }
  }
  // 同一材料中的重复字按读音合并，保留多音字的不同读法。
  const seen = new Set();
  return items.filter(item => {
    const key = item.face + '/' + item.answer;
    if (seen.has(key) || !HANZI_CHAR_RE.test(item.face)) return false;
    seen.add(key);
    return true;
  });
}

Component({
  properties: { items: { type: Array, value: [] } },
  data: {
    opened: false, sources: [], source: '', names: [], groupIndex: 0,
    choices: [], page: 0, pages: 0, selectedCount: 0, loading: false, message: '',
  },
  lifetimes: {
    detached() { this.seq++; },
  },
  observers: {
    items(rows) {
      if (!this.data.opened || !this.candidates) return;
      for (const row of rows) this.selected.delete((row.face || '').trim());
      this.renderChoices(this.data.page);
    },
  },
  methods: {
    open() {
      const sources = SOURCES.filter(s => auth.hasPerm(s.key));
      this.selected = new Map();
      this.catalogs = {};
      this.sessionToken = auth.getToken();
      this.seq = (this.seq || 0) + 1;
      this.setData({ opened: true, sources, selectedCount: 0, choices: [], names: [],
        loading: false, message: sources.length ? '' : '本家庭暂无可用的选字来源。' });
      if (sources.length) this.loadSource(sources[0].key);
    },
    close() {
      this.seq++;
      this.setData({ opened: false });
    },
    isCurrent(seq) {
      return seq === this.seq && this.sessionToken === auth.getToken();
    },
    switchSource(e) {
      this.loadSource(e.currentTarget.dataset.source);
    },
    async loadSource(source) {
      if (!auth.hasPerm(source)) return;
      const seq = ++this.seq;
      this.candidates = [];
      this.setData({ source, names: [], groupIndex: 0, choices: [], loading: true, message: '' });
      try {
        const groups = this.catalogs[source] || await loadGroups(source);
        if (!this.isCurrent(seq)) return;
        this.catalogs[source] = groups;
        this.setData({ names: groups.map(g => g.name) });
        if (groups.length) await this.selectGroup(0);
        else this.setData({ loading: false, message: '此来源暂无内容。' });
      } catch (e) {
        if (this.isCurrent(seq)) this.setData({ loading: false, message: '目录加载失败，请重试。' });
      }
    },
    changeGroup(e) { this.selectGroup(Number(e.detail.value)); },
    async selectGroup(index) {
      const group = this.catalogs[this.data.source][index];
      if (!group) return;
      const seq = ++this.seq;
      this.setData({ groupIndex: index, choices: [], loading: true, message: '' });
      try {
        const candidates = await loadCandidates(group);
        if (!this.isCurrent(seq)) return;
        this.candidates = candidates;
        this.renderChoices();
        this.setData({ loading: false, message: candidates.length ? '' : '此篇暂无可选汉字。' });
      } catch (e) {
        if (this.isCurrent(seq)) this.setData({ loading: false, message: '正文加载失败，请重试。' });
      }
    },
    retry() {
      if (this.data.names.length) this.selectGroup(this.data.groupIndex);
      else {
        delete this.catalogs[this.data.source];
        this.loadSource(this.data.source);
      }
    },
    turnPage(e) {
      const page = this.data.page + Number(e.currentTarget.dataset.step);
      if (page >= 0 && page < this.data.pages) this.renderChoices(page);
    },
    renderChoices(page = 0) {
      const existing = new Set(this.data.items.map(row => (row.face || '').trim()));
      const start = page * PAGE_SIZE;
      this.setData({ selectedCount: this.selected.size, page, pages: Math.ceil(this.candidates.length / PAGE_SIZE),
        choices: this.candidates.slice(start, start + PAGE_SIZE).map((item, i) => {
          const selected = this.selected.get(item.face);
          const inBatch = existing.has(item.face);
          const checked = inBatch || Boolean(selected && selected.answer === item.answer);
          return { ...item, i, checked, disabled: inBatch || Boolean(selected && !checked) };
        }) });
    },
    toggleChoice(e) {
      const choice = this.data.choices[Number(e.currentTarget.dataset.i)];
      if (!choice || choice.disabled) return;
      if (choice.checked) this.selected.delete(choice.face);
      else {
        const used = this.data.items.filter(row => (row.face || '').trim() || (row.answer || '').trim() || (row.extra || '').trim()).length;
        if (this.selected.size + used >= ITEMS_MAX) {
          wx.showToast({ title: '每批最多 ' + ITEMS_MAX + ' 条', icon: 'none' });
          return;
        }
        const { face, answer, extra } = choice;
        this.selected.set(face, { face, answer, extra });
      }
      this.renderChoices(this.data.page);
    },
    confirm() {
      if (!this.selected.size || this.sessionToken !== auth.getToken()) return;
      const existing = new Set(this.data.items.map(row => (row.face || '').trim()));
      const items = Array.from(this.selected.values()).filter(item => !existing.has(item.face));
      this.close();
      if (items.length) this.triggerEvent('add', { items });
    },
  },
});
