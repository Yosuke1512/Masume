# Masume デスクトップ版

リポジトリ直下の Web 版（`index.html` / `app.js` / `style.css`）を Electron で包んだデスクトップアプリです。
画面は Web 版と同じで、次の機能が加わります。

- ブックをファイル（`.masume`）として保存・開く（`Ctrl+S` / `Ctrl+Shift+S` / `Ctrl+O`）
- CSV の書き出し（Excel で文字化けしないよう BOM 付き）と読み込み
- CSV / TSV / `.masume` ファイルのドラッグ＆ドロップ
- 日本語のメニュー、ウィンドウの位置と大きさの記憶
- `.masume` ファイルのダブルクリックで開く（Windows のインストーラ版）

閉じるときに保存の確認は出しません。保存していない変更も自動で残り、次に起動したときに戻ります。

## 開発

```sh
cd desktop
npm install
npm start        # Web 版のファイルを web/ にコピーして起動
```

## ビルド

```sh
npm run dist:linux   # dist/Masume-<version>.AppImage
npm run dist:win     # dist/Masume-Setup-<version>.exe と portable 版（Windows で実行）
```

GitHub Actions の「Desktop」ワークフローでも Windows 版と Linux 版をビルドできます。

- Actions のタブから手動で実行すると、Artifacts からダウンロードできます
- `v0.1.0` のようなタグを push すると、Releases にも添付されます
