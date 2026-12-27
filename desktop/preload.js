// 画面（web/app.js）に、デスクトップ版だけで使える機能を window.masumeDesktop として渡す
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('masumeDesktop', {
  // ブックの保存。path が null なら保存先を尋ねる。{ path } を返し、やめたときは null
  saveBook: ({ text, path, name }) => ipcRenderer.invoke('book:save', { text, path, name }),
  // ブックを開く。{ path, text } を返し、やめたときは null
  openBook: () => ipcRenderer.invoke('book:open'),
  // パスを指定してブックを読む（ドロップしたファイル）
  readBook: path => ipcRenderer.invoke('book:read', path),
  // CSV の読み込み。{ name, data: Uint8Array } を返し、やめたときは null
  openCsv: () => ipcRenderer.invoke('csv:open'),
  // CSV の書き出し。保存したパスを返し、やめたときは null
  exportCsv: ({ text, name }) => ipcRenderer.invoke('csv:export', { text, name }),
  // 保存していない変更をどうするか尋ねる。'save' / 'discard' / 'cancel'
  confirmDiscard: name => ipcRenderer.invoke('confirm-discard', name),
  // ドロップされたファイルの実際のパス
  pathForFile: file => webUtils.getPathForFile(file),
  // メニューなどからの命令を受け取る
  onCommand: fn => ipcRenderer.on('command', (_event, cmd, arg) => fn(cmd, arg)),
});
