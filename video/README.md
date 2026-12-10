# PV（紹介動画）のソース

LP に載せている 40 秒の紹介動画の場面と、書き出しの手順です。
音は入れていません。伝えたいことはすべて画面の文字で出しています。

## ファイル

| | |
|---|---|
| `pv.html` | 場面のマークアップ。1920×1080 の `#stage` の中に 6 つの場面を重ねている |
| `pv.css` | 場面の見た目と、全場面の時間割 |
| `pv.js` | `#t=<秒>` を受けて、全部のアニメーションをその時刻で止める |
| `render.mjs` | コマを撮って ffmpeg でつなぐ書き出しスクリプト |

色と字は LP と同じものを使っています（`../design/tokens.css`、LINE Seed JP）。
4 番目の場面のスマホは、LP のヒーローと同じ `../design/demo.css` をそのまま読み込み、
`pv.css` の最後で `animation-delay` だけ PV の時刻に差し替えています。

## 時刻の固定

`pv.html` は `#t=<秒>` で時刻を固定できます。

```
http://127.0.0.1:8099/video/pv.html#t=24.5
```

読み込み後に `hashchange` を受けて、`getAnimations()` の全部を
その時刻へ seek して一時停止します。ページは読み直されないので、
1 コマあたり 0.2 秒ほどで撮れます。

`document.title` が進み具合を知らせます。

- `PV FONTS…` 字の読み込み待ち
- `PV READY t=24.500 n=71` 固定できた（`n` は動かしている数）

## 書き出し

```sh
node video/render.mjs
```

やっていること。

1. リポジトリの一番上を `http://127.0.0.1:8099` で配る
2. `agent-browser` でページを 1 回開き、字の読み込みを待つ
3. 25fps × 40 秒 = 1000 コマを、`#t=` を進めながら `#stage` だけ撮る
4. ffmpeg で MP4（H.264、`+faststart`）と WebM（VP9）を作る
5. 見どころの 1 コマを WebP のポスターにする

書き出し先は `public/` です。

| | |
|---|---|
| `public/pv.mp4` | H.264 / yuv420p / `+faststart` |
| `public/pv.webm` | VP9 |
| `public/pv-poster.webp` | ポスター（タイトルの場面） |
| `public/pv.vtt` | 画面の文字を追った字幕。音は無いが、読み上げと検索のために付けている |

コマは OS の一時フォルダに作って、終わったら消します。

### いるもの

- `agent-browser`
- `ffmpeg`（`libx264` と `libvpx-vp9`）
- `python3`（コマを撮るあいだだけ配るため）

### 変えたいとき

`render.mjs` の上のほうに `FPS` と `SECONDS` があります。
`SECONDS` を変えるときは `pv.css` の時間割と `public/pv.vtt` も合わせてください。

## 気をつけること

- `pv.html` の中のスマホのマークアップは、`index.html` のヒーローからの写しです。
  `render.mjs` が書き出しの前に両方を見比べて、ずれていたら止まります。
  ヒーローのデモを直したときは、`pv.html` にも同じ形を写してください。
- アイコンは `../public/brand/` の公式素材だけを使っています。似せた絵は描きません。
- LINE のロゴは使いません。
