const DATAURL_MAX = 760000;

/* 本地文件 → base64 dataURL */
function readDataUrl(path) {
  return new Promise((resolve, reject) => {
    wx.getFileSystemManager().readFile({
      filePath: path,
      encoding: 'base64',
      success: res => resolve('data:image/jpeg;base64,' + res.data),
      fail: reject,
    });
  });
}

function compressImg(path, quality) {
  return new Promise((resolve, reject) => {
    wx.compressImage({ src: path, quality: quality, success: res => resolve(res.tempFilePath), fail: reject });
  });
}

/* 压到服务端上限内:先压 60,还超再压 30,仍超则放弃这张(开发工具无压缩接口用原图) */
async function toUploadable(path) {
  let src = path;
  try { src = await compressImg(path, 60); } catch (e) { src = path; }
  let dataUrl = await readDataUrl(src);
  if (dataUrl.length > DATAURL_MAX) {
    try {
      const q2 = await compressImg(path, 30);
      dataUrl = await readDataUrl(q2);
    } catch (e) { /* 保住第一次的结果 */ }
  }
  if (dataUrl.length > DATAURL_MAX) throw new Error('pic-too-large');
  return dataUrl;
}

module.exports = { toUploadable };
