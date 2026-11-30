const hz = require('../../utils/hanzi');
const drawCardImage = require('../../utils/hanzi-card-image');
const auth = require('../../utils/auth');

function createCardPage({ zen = false } = {}) {
  return {
    data: {
      item: null,
      pos: 0,
      total: 0,
      pyColor: '#FF9500',
      pinyinHidden: false,
      pinyinRevealed: false,
      showStrokeOrder: !zen,
      strokeImage: '',
      sheetColumns: 0,
      sheetRows: 0,
      strokeUnavailable: false,
      strokeCount: 0,
      steps: [],
      status: '正在打开字卡…',
    },

    onLoad(options = {}) {
      const scope = options.g ? decodeURIComponent(options.g) : hz.ALL_KEY;
      const char = options.c ? decodeURIComponent(options.c) : '';
      const group = options.group ? decodeURIComponent(options.group) : '';
      auth.ensurePerm('chars', allowed => {
        if (this.closed) return;
        if (!allowed) {
          this.showError('本家庭未开通识字功能');
          return;
        }
        const open = () => {
          this.cards = hz.scopeCards(scope);
          const index = zen ? 0 : this.cards.findIndex(card => card.char === char && (!group || card.groupKey === group));
          if (!this.cards[index]) return false;
          this.render(index);
          hz.syncMastered(map => this.mergeMastered(map));
          return true;
        };
        if (open()) return;
        const token = auth.getToken();
        hz.fetchDataset(() => {
          if (this.closed || token !== auth.getToken()) return;
          if (!open()) this.showError(zen && hz.isValidScope(scope) ? '这组还没有汉字' : '内容不存在');
        });
      });
    },

    showError(status) {
      this.setData({ status });
      if (!zen) {
        wx.showToast({ title: status, icon: 'none' });
        this.backTimer = setTimeout(() => this.onClose(), 600);
      }
    },

    onShow() {
      if (!this.data.item) return;
      this.mergeMastered(hz.loadMastered());
      const pinyinHidden = hz.isPinyinHidden();
      if (pinyinHidden !== this.data.pinyinHidden) this.setData({ pinyinHidden, pinyinRevealed: false });
    },

    onUnload() {
      this.closed = true;
      clearTimeout(this.backTimer);
    },

    render(index, direction) {
      const item = hz.charView(this.cards[index], hz.loadMastered());
      if (!zen) wx.setNavigationBarTitle({ title: item.char + ' ' + item.groupName });
      const generation = (this.generation || 0) + 1;
      this.generation = generation;
      this.setData({
        ...(zen ? this.zenCardState(direction) : {}),
        item,
        pos: index + 1,
        total: this.cards.length,
        pyColor: item.py.indexOf('ü') >= 0 ? '#7048E8' : '#FF9500',
        pinyinHidden: hz.isPinyinHidden(),
        pinyinRevealed: false,
        strokeImage: '',
        strokeUnavailable: false,
        strokeCount: 0,
        steps: [],
      });
      // 区分「离开又翻回同一字」的两次请求，防止旧图覆盖当前卡。
      const current = () => !this.closed && this.generation === generation;
      hz.fetchStrokes(item.char, data => {
        if (!current()) return;
        if (data && Array.isArray(data.strokes) && data.strokes.length) this.applyStrokes(data, current);
        else this.setData({ strokeUnavailable: true });
      });
    },

    applyStrokes(data, current) {
      const char = this.data.item.char;
      if (!this.cardImages) this.cardImages = new Map();
      if (this.cardImages.has(char)) {
        this.setData(this.cardImages.get(char));
        return;
      }
      // 导出完成前不可复用同一画布。连翻时只需等待最后一张卡。
      if (this.exportingImage) {
        this.nextImage = () => { if (current()) this.applyStrokes(data, current); };
        return;
      }
      this.exportingImage = true;
      const finish = patch => {
        if (current() && patch) this.setData(patch);
        this.exportingImage = false;
        const next = this.nextImage;
        this.nextImage = null;
        if (next) next();
      };
      const failed = () => finish({ strokeUnavailable: true, strokeCount: 0 });
      this.setData({ strokeCount: data.strokes.length }, () => {
        if (!current()) { finish(); return; }
        const query = wx.createSelectorQuery().in(this);
        query.select('#card-renderer').fields({ node: true });
        query.exec(result => {
          if (!current()) { finish(); return; }
          const canvas = result && result[0] && result[0].node;
          if (!canvas) { failed(); return; }
          try {
            const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
            const sheet = drawCardImage(canvas, data.strokes, win, this.data.showStrokeOrder);
            wx.canvasToTempFilePath({
              canvas, fileType: 'png', destWidth: canvas.width, destHeight: canvas.height,
              success: ({ tempFilePath }) => {
                if (!tempFilePath) { failed(); return; }
                const patch = { ...sheet, strokeImage: tempFilePath, strokeCount: data.strokes.length };
                if (!this.closed && current()) this.cardImages.set(char, patch);
                finish(patch);
              },
              fail: failed,
            });
          } catch (e) { failed(); }
        });
      });
    },

    onToggleCardPinyin() {
      if (this.data.pinyinHidden) this.setData({ pinyinRevealed: !this.data.pinyinRevealed });
    },

    mergeMastered(map) {
      const item = this.data.item;
      if (this.closed || !item) return;
      const mastered = !!map[item.char];
      if (mastered !== item.mastered) this.setData({ item: { ...item, mastered } });
    },

    onToggleMaster() {
      const item = this.data.item;
      if (!item) return;
      hz.markMastered(item.char, !hz.loadMastered()[item.char]);
      this.mergeMastered(hz.loadMastered());
    },

    step(delta) {
      const { pos, total } = this.data;
      if (total > 1) this.render((pos - 1 + delta + total) % total, delta > 0 ? 'l' : 'r');
    },

    onPrev() { this.step(-1); },
    onNext() { this.step(1); },

    onTouchStart(e) {
      this.touchStart = e.touches[0];
    },

    onTouchEnd(e) {
      const start = this.touchStart;
      this.touchStart = null;
      const end = e.changedTouches[0];
      if (!start || !end) return;
      const dx = end.clientX - start.clientX;
      const dy = end.clientY - start.clientY;
      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy)) this.step(dx < 0 ? 1 : -1);
    },

    onClose() {
      wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/hanzi/hanzi' }) });
    },
  };
}

module.exports = createCardPage;
