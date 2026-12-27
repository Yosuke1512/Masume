// Web 版（リポジトリ直下）の画面ファイルを desktop/web/ にコピーする。デスクトップ版はこれを読み込んで表示する
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(desktop, 'web');
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
for (const name of ['index.html', 'app.js', 'style.css']) copyFileSync(join(desktop, '..', name), join(out, name));
console.log('web files copied to', out);
