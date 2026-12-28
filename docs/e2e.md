# ローカルの通し試験（e2e）

LINE・Muse・Grok の認証情報なしで、line2bot を `cf dev` ごと外から叩いて確かめる。設計は [design.md](design.md) の 4〜8 節。

## 動かし方

```sh
pnpm run e2e:selftest       # 偽物（LINE と Grok）自体の試験。アプリなしで動く
pnpm run e2e                # 全シナリオ
pnpm run e2e muse leave     # ファイル名に muse か leave を含むシナリオだけ
```

`pnpm run e2e` は次の順に動く。

1. `pnpm run db:migrate:local` でローカルの D1 にマイグレーションを当てる。
2. 偽の LINE と偽の Grok を空いているポートで立てる。
3. 下の環境変数を付けて `cf dev` を起動し、`GET /healthz` を待つ（最大90秒）。
4. 署名付きの空の `POST /webhook` が 200 を返すか確かめる。返さなければ `app not ready` と出して止まる。Phase 1 の本体がまだ無いときはここで終わる。
5. `test/e2e/scenario-*.ts` を順に流す。各シナリオの後に共通の不変条件（下記）を確かめる。
6. 失敗しても `cf dev` と偽物を必ず止める。`cf dev` のログは `$TMPDIR/line2bot-e2e-*.log` に残る。

ユーザー ID とグループ ID は毎回ランダムに作るので、ローカルの D1 や Durable Object を消さなくても繰り返し流せる。ただし、シナリオが依頼の途中で落ちた回の後は、返信待ちのアラームがローカルの Durable Object に残る。次の回でそのアラームが動き、今の偽の LINE が発行していない返信トークンで返信するので、最初のシナリオが `Invalid reply token` で落ちる（2026-12-09 に再現）。もう一度流せば通る。

## アプリに渡す設定

`cf dev` の子プロセスに次の環境変数を渡す。`cloudflare.config.ts` は `bindings.text(process.env.X ?? 既定値)` で読み、秘密は `bindings.secret()` で受ける。`cf dev` では `bindings.secret()` もプロセスの環境変数から読まれ、`.env` より優先される（2026-12-09 に実測）。

| 変数 | e2e での値 |
|---|---|
| `LINE_API_BASE` | 偽の LINE の URL（`/v2/bot/...` を受ける） |
| `LINE_LOGIN_BASE` | 同じ URL（`/oauth2/v2.1/verify` を受ける） |
| `LINE_CHANNEL_SECRET` | 毎回ランダム。webhook の署名に使う |
| `LINE_CHANNEL_TOKEN` | 毎回ランダム。違うと偽の LINE は 401 を返す |
| `MINIAPP_CHANNEL_ID` | `2000000000`。verify の `client_id` と照合する |
| `REPLY_WINDOW_MS` | `3000` |
| `RETENTION_MODE` | `strict` |
| `GROK_WEBHOOK_HOSTS` | 偽の Grok の `127.0.0.1:<port>`。本番の既定値は `api2.cursor.sh` で、ループバックの http はここに書いたときだけ通る |
| `CONNECTION_KEK`、`SESSION_KEY` | 毎回ランダム |

偽の LINE は、ミニアプリの ID トークンとして `idt:<userId>` を受け、`sub = userId` を返す。

## 偽物がすること

- **偽の LINE（`fake-line.ts`）**: 返信トークンは自分が発行したものだけを1回だけ受け付け、`FAKE_TOKEN_TTL_MS`（既定60秒）を過ぎると `400 {"message":"Invalid reply token"}` を返す。`sentMessages` の ID と `quoteToken` を返す。`sender.name` が20文字を超えるか「LINE」を含むときと、postback の `data` が300文字を超えるときは 400。ローディングはユーザー宛てだけ 202、グループ宛ては 400。在籍確認とグループ概要は、シナリオが決めた名簿に従って 200 か 404。webhook は本文の生のバイト列に HMAC-SHA256 をかけ、Base64 にして `x-line-signature` に入れて送る。
- **偽の Grok（`fake-agent.ts`）**: ルーティンの URL ごとに `Authorization: Bearer <crsr_キー>` を確かめ、`200 {"success":true,"runUuid":...}` を返す。決めた遅延の後、ユーザーの MCP Bearer で `/mcp` に `initialize` と `tools/call` を送る。呼ぶ送信ツールは、受け取ったプロンプトが名前で指定しているものを使う（名前が無ければ error にする）。応答は JSON でも SSE でも読む。

## シナリオ

| ファイル | 確かめること |
|---|---|
| `scenario-5-4.ts` | 仕様 5.4（設計 8 節）をそのまま流す。署名違いの webhook は 4xx。A と B がミニアプリ API で連携 → A のメンションにすぐ「AのGrok Botが考えています。1分ほどしたら［結果を見る］を押してください。」と [結果を見る] → 押すと「AのGrok Bot」が投票ボタン付きで答える → B がボタンを押すと A の AI へ → C が引用すると A の AI へ（選択なし、前回の回答がプロンプトに入る。どちらも受付の返事と [結果を見る] を通る）→ B のメンションで B が自動登録され「誰の AI で答える？」に「AのGrok Bot」と「BのGrok Bot」 → C が押しても無視 → B が A を選ぶ → 起動前に A と B の在籍確認 → すぐに受付の返事と [結果を見る] → エージェントが5秒かかる間に押すと「まだ考えています。少ししてからもう一度押してください。」とボタン → B の依頼を別の持ち主の Bearer で `reply_to_line` に渡すとサーバーが `rejected(not_owner)` で拒否 → A 自身の Bearer なら `queued_for_pickup` → 押すと回答、もう一度押すと再表示 → 再送されたイベントで返信も起動も増えない |
| `scenario-muse.ts` | Muse を見張り URL で起こし、MCP で答えさせる。偽の Muse（シナリオ自身）がミニアプリと同じ順でプロンプト用のキーと見張り URL を受け取り、接続を保存する → 何も待っていない見張り URL は `{"pending":[]}`（`Cache-Control: no-store`）、知らないキーは 404 → 1対1の依頼でローディングが出て、フック役が見張り URL にまだ見ていない request_id を見つける → `list_pending_requests` の record に request_id・場所・依頼者区分・権限範囲・LINE の本文が入り、生 ID と `reply_to_line` の名前は入らない → `reply_to_line` で答え、回答が「MのMuse」と Muse のアイコンで出て、見張り URL から消える → 2つ目の依頼は新しい request_id で、record に1つ目の往復が入る → 古い中継アドレス宛てのメールは拒否され、LINE に出ない（Local Explorer の `/email/routing/send`） |
| `scenario-card.ts` | エージェントが `reply_to_line` に予定の `card` を付けると、引用なしの Flex のカード1枚で出る（altText は「予定を追加しました：件名 日時」、場所とエージェントの一言がカードに入る）→ グループなので答えは受付の返事の [結果を見る] から出る。未連携の C がそのカードを引用すると、選択なしで同じ AI へ続き、プロンプトの「前回のあなたの回答」がカードの要約になる |
| `scenario-leave.ts` | `memberLeft` で B の紐付けだけが消え、次のメンションは選択なしで A の AI の受付の返事になり、[結果を見る] で答えが出る。`leave` の後に届いた送信は `rejected` で、グループには何も出ない |

`scenario-5-4.ts` では、C が B の選択ボタンを押した後、同じトークで直前の回答をもう一度取り出してから B が選ぶ。`ChatDO` はイベントを時刻順に 1 件ずつ処理するので、再表示の返信で C の操作まで処理が進んだと分かる。タイマーで遅れて届く返信や余計な起動も検出するため、C の操作後の監視（返信期限＋1秒）は B の回答待ちと並行して続ける。再配信には新しい返信がないので、最後は返信期限＋1秒を待ってから返信数と起動数を照合する。

## 共通の不変条件

各シナリオの後に、そのシナリオ中の記録だけを対象に確かめる。

- どの返信トークンも1回しか使われていない。偽の LINE への返信はすべて成功している。
- `sender.name` が付いた吹き出しは「<名前>のMuse」か「<名前>のGrok Bot」で、20文字以内。エージェントの回答は、その持ち主の名前で出ている。
- 送信ツールが `delivered` を返したら回答がトークに出ている。`queued_for_pickup` なら回答か [結果を見る] がトークに出ている。
- 偽の Grok が受け取った本文に `[UCR][0-9a-f]{32}`（生の LINE ID）が無い。
- push・multicast・broadcast・narrowcast を呼んでいない。ローディングをグループ宛てに呼んでいない。

## 実機のチャネルに向けるとき

偽物は本物の返信トークンを作れないので、実機ではシナリオを人が流す。

1. `.env` に実チャネルの `LINE_CHANNEL_SECRET`・`LINE_CHANNEL_TOKEN`・`MINIAPP_CHANNEL_ID` を入れ、`LINE_API_BASE`・`LINE_LOGIN_BASE`・`REPLY_WINDOW_MS` は渡さない（既定の `https://api.line.me` と本番の待ち時間になる）。
2. `cf dev` を Cloudflare Tunnel などで HTTPS に出し、LINE Developers コンソールの webhook URL を `<トンネルの URL>/webhook` にする。
3. ミニアプリで Muse 用のプロンプトを作って Muse に渡すか、Grok のルーティン URL とキーを登録する。プロンプトの MCP と見張り URL は `PUBLIC_BASE_URL` から作られるので、トンネルの URL にしておく。
4. 実際のグループで `scenario-5-4.ts` と同じ手順を流し、上の不変条件を目で確かめる。あわせて設計 9 節の 1・2・8（引用の ID、グループの postback の userId、`sub` と userId の一致）を確かめる。
