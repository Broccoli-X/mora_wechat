const draw = require('./hanzi-draw');

// 整字占左上角 3×3 格，笔顺从第四行依次排列，页面各自裁出需要的方格。
function drawCardImage(canvas, strokes, win, includeSteps = true) {
  const stepCount = includeSteps ? strokes.length : 0;
  const sheetColumns = Math.max(3, Math.ceil(Math.sqrt(stepCount)));
  const sheetRows = 3 + Math.ceil(stepCount / sheetColumns);
  const requested = Math.ceil((win.windowWidth || 375) * 150 / 750 * (win.pixelRatio || 1));
  const cell = Math.max(1, Math.min(requested, 256, Math.floor(2048 / Math.max(sheetColumns, sheetRows))));
  canvas.width = cell * sheetColumns;
  canvas.height = cell * sheetRows;
  const ctx = canvas.getContext('2d');
  const frames = strokes.map(path => ({ segs: draw.parsePath(path) }));
  const bounds = draw.charBBox(strokes, 0.02);
  draw.drawChar(ctx, frames, draw.makeTransform(bounds, 3 * cell, 3 * cell), '#333333');
  if (!includeSteps) return { sheetColumns, sheetRows, steps: [] };
  const transform = draw.makeTransform(bounds, cell, cell);
  const steps = frames.map((_, i) => {
    const x = i % sheetColumns;
    const y = 3 + Math.floor(i / sheetColumns);
    ctx.save();
    ctx.translate(x * cell, y * cell);
    draw.drawStep(ctx, frames, transform, i + 1);
    ctx.restore();
    return { x, y, number: i + 1 };
  });
  return { sheetColumns, sheetRows, steps };
}

module.exports = drawCardImage;
