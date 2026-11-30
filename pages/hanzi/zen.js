const createCardPage = require('./card-page');

const cardPage = createCardPage({ zen: true });

Page({
  ...cardPage,
  data: {
    ...cardPage.data,
    statusBarH: 20,
    prev: null,
    dir: 'r',
    seq: 0,
  },

  onLoad(options) {
    try {
      const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      if (win.statusBarHeight) this.setData({ statusBarH: win.statusBarHeight });
    } catch (e) { /* 旧基础库沿用默认状态栏高度 */ }
    cardPage.onLoad.call(this, options);
  },

  onUnload() {
    clearTimeout(this.exitTimer);
    cardPage.onUnload.call(this);
  },

  zenCardState(direction) {
    const { item, pinyinHidden, pinyinRevealed, seq } = this.data;
    // 退出的卡只显示字头，交互控件留在当前卡。
    const prev = item && {
      char: item.char,
      py: !pinyinHidden || pinyinRevealed ? item.py : '',
      pyColor: this.data.pyColor,
      color: item.color,
      mastered: item.mastered,
    };
    clearTimeout(this.exitTimer);
    if (prev) {
      try { wx.vibrateShort({ type: 'light', fail() {} }); } catch (e) { /* 设备未支持轻振 */ }
      // 与字母卡 300ms 的退场动画配合，快速连翻时仅清掉这一次的旧卡。
      this.exitTimer = setTimeout(() => {
        if (!this.closed && this.data.seq === seq + 1) this.setData({ prev: null });
      }, 320);
    }
    return {
      prev,
      dir: direction || 'r',
      seq: seq + 1,
    };
  },
});
