// Masume デスクトップ版のメインプロセス。web/ の画面を1つのウィンドウで開き、メニューとファイルの読み書きを受け持つ
const { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, screen, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const MAX_FILE = 50 * 1024 * 1024;
const ALL_FILES = { name: 'すべてのファイル', extensions: ['*'] };
const BOOK_FILTERS = [{ name: 'Masume ブック', extensions: ['masume'] }, ALL_FILES];
let win = null;
let pendingBook = null; // 起動時に渡されたブック。画面の読み込みが終わってから開く

const send = (cmd, arg) => { if (win) win.webContents.send('command', cmd, arg); };
const withExt = (file, ext) => (path.extname(file).toLowerCase() === `.${ext}` ? file : `${file}.${ext}`);
// 保存ダイアログに最初に出すファイル名（使えない文字は _ にする）
const fileName = (name, ext) => `${String(name || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim().slice(0, 120) || '無題のブック'}.${ext}`;
const isBookPath = file => typeof file === 'string' && path.isAbsolute(file) && path.extname(file).toLowerCase() === '.masume';
// コマンドライン（ファイルのダブルクリックなど）で渡された .masume ファイル
const bookArg = (argv, cwd) => argv.slice(1).map(a => path.resolve(cwd, a)).find(a => isBookPath(a) && fs.existsSync(a)) || null;

/* ---------- ウィンドウの位置と大きさ ---------- */
const stateFile = () => path.join(app.getPath('userData'), 'window-state.json');
function readWindowState() {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    if (![s.x, s.y, s.width, s.height].every(Number.isFinite)) return null;
    // 外したモニターの上など、見えない位置には出さない
    const visible = screen.getAllDisplays().some(({ workArea: a }) =>
      s.x < a.x + a.width - 80 && s.x + s.width > a.x + 80 && s.y >= a.y - 20 && s.y < a.y + a.height - 80);
    return visible ? s : { width: s.width, height: s.height, maximized: s.maximized };
  } catch {
    return null;
  }
}
function saveWindowState() {
  if (!win || win.isDestroyed()) return;
  try {
    fs.writeFileSync(stateFile(), JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() }));
  } catch {
    // 覚えられなくても動作は続ける
  }
}

function createWindow() {
  const s = readWindowState() || {};
  win = new BrowserWindow({
    width: Math.max(800, s.width || 1280),
    height: Math.max(560, s.height || 820),
    x: s.x,
    y: s.y,
    minWidth: 640,
    minHeight: 480,
    title: 'Masume',
    icon: path.join(__dirname, 'build', 'icon.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0e1311' : '#f2f5f2',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  // 自動テストのときはウィンドウを画面に出さない
  win.once('ready-to-show', () => {
    if (process.env.MASUME_HIDE_WINDOW) return;
    if (s.maximized) win.maximize();
    win.show();
  });
  // 画面の外へのページ移動や新しいウィンドウは開かない（ファイルをドロップしたときの移動も含む）
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.on('did-finish-load', () => {
    if (pendingBook) openBookPath(pendingBook);
    pendingBook = null;
  });
  win.on('close', saveWindowState);
  win.on('closed', () => { win = null; });
  win.loadFile(path.join(__dirname, 'web', 'index.html'));
}

/* ---------- メニュー ---------- */
function buildMenu() {
  return Menu.buildFromTemplate([
    {
      label: 'ファイル(&F)',
      submenu: [
        { id: 'new', label: '新しいブック', accelerator: 'CmdOrCtrl+N', click: () => send('new') },
        { id: 'open', label: '開く…', accelerator: 'CmdOrCtrl+O', click: () => send('open') },
        { type: 'separator' },
        { id: 'save', label: '保存', accelerator: 'CmdOrCtrl+S', click: () => send('save') },
        { id: 'saveAs', label: '名前を付けて保存…', accelerator: 'CmdOrCtrl+Shift+S', click: () => send('saveAs') },
        { type: 'separator' },
        { id: 'importCsv', label: 'CSV / TSV を読み込む…', click: () => send('importCsv') },
        { id: 'exportCsv', label: 'CSV に書き出す…', click: () => send('exportCsv') },
        { type: 'separator' },
        { role: 'quit', label: '終了' },
      ],
    },
    {
      // 元に戻す・コピーなどのキーは画面側で処理するので、メニューには表示だけする（registerAccelerator: false）
      label: '編集(&E)',
      submenu: [
        { id: 'undo', label: '元に戻す', accelerator: 'CmdOrCtrl+Z', registerAccelerator: false, click: () => send('undo') },
        { id: 'redo', label: 'やり直す', accelerator: 'CmdOrCtrl+Y', registerAccelerator: false, click: () => send('redo') },
        { type: 'separator' },
        { role: 'cut', label: '切り取り', registerAccelerator: false },
        { role: 'copy', label: 'コピー', registerAccelerator: false },
        { role: 'paste', label: '貼り付け', registerAccelerator: false },
        { type: 'separator' },
        { id: 'insertChart', label: 'グラフを作成', click: () => send('insertChart') },
        { id: 'checks', label: '検算ルール', click: () => send('checks') },
      ],
    },
    {
      label: '表示(&V)',
      submenu: [
        { role: 'zoomIn', label: '拡大' },
        { role: 'zoomOut', label: '縮小' },
        { role: 'resetZoom', label: '実際のサイズ' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全画面表示' },
        ...(app.isPackaged ? [] : [{ role: 'toggleDevTools', label: '開発者ツール' }]),
      ],
    },
    {
      label: 'ヘルプ(&H)',
      submenu: [
        { id: 'help', label: '使い方とショートカット', accelerator: 'F1', click: () => send('help') },
        {
          label: 'Masume について',
          click: () => dialog.showMessageBox(win, {
            title: 'Masume について',
            message: `Masume ${app.getVersion()}`,
            detail: `モダンな見た目の簡易表計算アプリ\nElectron ${process.versions.electron}`,
          }),
        },
      ],
    },
  ]);
}

/* ---------- ファイル ---------- */
async function readBookFile(file) {
  if ((await fs.promises.stat(file)).size > MAX_FILE) throw new Error('ファイルが大きすぎます');
  return { path: file, text: await fs.promises.readFile(file, 'utf8') };
}
async function openBookPath(file) {
  try {
    send('open-path', await readBookFile(file));
  } catch (e) {
    dialog.showErrorBox('Masume', `ファイルを開けませんでした。\n${file}\n${e.message}`);
  }
}
// 途中で失敗しても元のファイルが壊れないよう、一時ファイルに書いてから置き換える
async function writeFileSafely(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.promises.writeFile(tmp, text, 'utf8');
  await fs.promises.rename(tmp, file);
}

ipcMain.handle('book:save', async (_e, { text, path: target, name } = {}) => {
  if (typeof text !== 'string') throw new Error('保存するデータがありません');
  let file = isBookPath(target) ? target : null;
  if (!file) {
    const r = await dialog.showSaveDialog(win, {
      title: '名前を付けて保存',
      defaultPath: path.join(app.getPath('documents'), fileName(name, 'masume')),
      filters: BOOK_FILTERS,
    });
    if (r.canceled || !r.filePath) return null;
    file = withExt(r.filePath, 'masume');
  }
  await writeFileSafely(file, text);
  app.addRecentDocument(file);
  return { path: file };
});
ipcMain.handle('book:open', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'ブックを開く', properties: ['openFile'], filters: BOOK_FILTERS });
  if (r.canceled || !r.filePaths.length) return null;
  app.addRecentDocument(r.filePaths[0]);
  return readBookFile(r.filePaths[0]);
});
ipcMain.handle('book:read', (_e, file) => {
  if (!isBookPath(file)) throw new Error('Masume のブック（.masume）ではありません');
  return readBookFile(file);
});
ipcMain.handle('csv:open', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'CSV / TSV を読み込む',
    properties: ['openFile'],
    filters: [{ name: 'CSV / TSV', extensions: ['csv', 'tsv', 'txt'] }, ALL_FILES],
  });
  if (r.canceled || !r.filePaths.length) return null;
  const file = r.filePaths[0];
  if ((await fs.promises.stat(file)).size > MAX_FILE) throw new Error('ファイルが大きすぎます');
  return { name: path.basename(file), data: await fs.promises.readFile(file) };
});
ipcMain.handle('csv:export', async (_e, { text, name } = {}) => {
  if (typeof text !== 'string') throw new Error('書き出すデータがありません');
  const r = await dialog.showSaveDialog(win, {
    title: 'CSV に書き出す',
    defaultPath: path.join(app.getPath('documents'), fileName(name, 'csv')),
    filters: [{ name: 'CSV', extensions: ['csv'] }, ALL_FILES],
  });
  if (r.canceled || !r.filePath) return null;
  const file = withExt(r.filePath, 'csv');
  await writeFileSafely(file, text);
  return file;
});
ipcMain.handle('confirm-discard', async (_e, name) => {
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    title: 'Masume',
    message: `「${String(name).slice(0, 80)}」への変更を保存しますか？`,
    detail: '保存しないと、変更は失われます。',
    buttons: ['保存', '保存しない', 'キャンセル'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  });
  return ['save', 'discard', 'cancel'][response];
});

/* ---------- 起動 ---------- */
// ウィンドウは1つだけ。2つ目を起動したら（別の .masume をダブルクリックしたときなど）、今のウィンドウで開く
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv, cwd) => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
    const file = bookArg(argv, cwd);
    if (file) openBookPath(file);
  });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(buildMenu());
    pendingBook = bookArg(process.argv, process.cwd());
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
  // 閉じる直前の自動保存（localStorage）を確実にディスクへ書き出す
  app.on('will-quit', () => session.defaultSession.flushStorageData());
}
