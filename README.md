# line2bot（LINE Bot連携）

LINE のトークから自分の AI エージェントに依頼し、その回答を LINE に返す bot です。Cloudflare Workers の上で動きます。

本番サービスは https://line2bot.com です。

このリポジトリは Business Source License 1.1 で公開しています。OSI の定義するオープンソースではありません。ソースコードの公開です。条件は[ライセンス](#ライセンス)にあります。

## できること

利用者は LINE 公式アカウントを友だち追加し、ミニアプリで自分のエージェントの接続情報を登録します。公式アカウントの開設も、Messaging API の設定も、サーバーの構築も要りません。

- 1 対 1 のトークで、自分のエージェントと話せます。
- 友だちとのグループトークに公式アカウントを招待すると、`@` メンションでエージェントが答えます。
- グループでは、誰のエージェントが答えるかをその場で選べます。
- 自分自身の依頼は、確認なしで何でもできます。
- グループのほかの人がエージェントに頼めることは、ミニアプリの「他ユーザーからの操作」で、カレンダーとメールなどの 2 項目について「操作禁止／閲覧のみ／操作を許可」から選べます。範囲の中は確認なしで実行し、範囲の外は「{ニックネーム}さんが許可していないので、できません」と断ります。範囲は AI への指示として依頼のたびに伝えるものなので、プロンプトインジェクションなどで破られる可能性はあります。Muse / Grok Bot 側の設定は誰でも同じで、範囲を変えても設定し直す必要はありません。
- 返信は「{ニックネーム}のMuse」「{ニックネーム}のGrok Bot」という名前と、AI ごとのアイコンで届きます。
- 記憶やコネクタを持った「自分の」エージェントが、LINE の中で動きます。
- いつでも連携を解除できます。つなぎ先・鍵・グループとのつながりは消え、ニックネームと「他ユーザーからの操作」の設定だけが残ります。

対応するエージェントは 2 種類です。

| エージェント | 依頼の渡し方 | 回答の戻し方 |
|---|---|---|
| Muse | 見張り URL と MCP（Muse のフックが 30 秒ごとに確かめる） | MCP |
| Grok Bot | Webhook ルーティン | MCP |

非公開 API もブラウザの自動操作も使いません。

何がどう動くかは [docs/spec.md](docs/spec.md) にまとめてあります。

## しくみ

Worker は 1 つです。`src/index.ts` が入口をすべて持ちます。

- `POST /webhook` が LINE の Webhook を受けます。署名を検証し、メンションだけを拾います。
- `/mcp` がエージェント向けの MCP サーバーです。エージェントは Bearer トークンで呼びます。ツールは 3 つで、回答待ちの依頼を並べる `list_pending_requests`、依頼を 1 件読む `get_request`、回答を LINE に戻す `reply_to_line` です。依頼者が持ち主かどうかはサーバーが決めて依頼文に書きます。回答を戻せるのは、その依頼の鍵を持つ持ち主だけです。
- `/api/*` がミニアプリの JSON API です。LINE ログインの ID トークンでセッションを作ります。
- `GET /w/<見張りキー>` が、Muse のフックに回答待ちの依頼の ID だけを返します。中身は返しません。
- `GET /healthz` が `ok` を返します。
- `email()` は届いたメールを読まずに、すべて拒否します。line2bot はメールを使いません。
- `scheduled()` が 1 時間ごとに走り、期限切れのデータを片付けます。

ミニアプリ自体は静的ファイルです。`app/` をビルドしたものを `ASSETS` バインディングが `/app/` で配信します。Worker のコードは通りません。

トークごとに Durable Object（`ChatDO`）を 1 つ持ちます。イベント、返信トークン、ジョブ、回答はここに置きます。利用者ごとの設定と暗号化した接続情報は D1 に入ります。

回答はすべて LINE の reply（応答メッセージ）で返します。push は使いません。1 対 1 のトークでは「考え中」のアニメーションを出して返信枠のうちは待ち、間に合わなければ「考えています」と `結果を見る` ボタンを返します。グループでは待たずに、依頼を AI に渡したらすぐ「{表示名}が考えています。1分ほどしたら［結果を見る］を押してください。」と `結果を見る` ボタンを返します。回答はいつも 1 分を超えるためです。押されたときに回答を出し、まだなら「まだ考えています」ともう一度ボタンを返します。受け取られなかった回答は 24 時間で消えます。

グループで読むのは bot 宛ての発言だけです。ほかの発言は読みません。保存もログにも残しません。接続情報は `CONNECTION_KEK` で暗号化し、利用者ごとに分けて持ちます。エージェントには LINE のユーザー ID も、チャネルアクセストークンも渡しません。

設計の詳細は [docs/design.md](docs/design.md) にあります。

## 自分で動かす

### 必要なもの

- Node 22.18 以降。
- Cloudflare アカウント。Workers Paid を前提にしています。Free プランは 1 日 10 万リクエストまでで、見張り URL だけで Muse 1 人あたり 1 日 2,880 回を使います。
- Cloudflare で DNS を管理するドメイン 1 つ。
- LINE ビジネス ID。同じプロバイダーに Messaging API チャネルと LINE MINI App チャネルを作ります。プロバイダーが違うと、ミニアプリの `sub` と Webhook の `userId` が一致しません。チャネルのプロバイダーは後から移せません。
- 試験で使う LINE アカウント。グループの動きを確かめるには 3 つ要ります。

Cloudflare の操作には `cf` CLI を使います。`wrangler` は直接呼びません。

### ローカルで動かす

偽の LINE と偽のエージェントを相手に、認証情報なしで動かせます。

```sh
git clone https://github.com/webazarashi/line2bot.git
cd line2bot
pnpm install
cp .env.example .env   # 偽の秘密。LINE_API_BASE はローカルの偽 LINE を指します
pnpm run db:migrate:local
pnpm run dev            # GET /healthz が ok を返し、ミニアプリは /app/ に出ます
```

`pnpm run dev:fake` は、偽の LINE と偽の Grok ルーティンに向けて `cf dev` を起動し、ルーティンの POST 先 URL とキーを表示します。`VITE_LIFF_ID` が無いとき、ミニアプリは開発用のログインを出し、`idt:<userId>` を送ります。偽の LINE はこれを受け付けます。そのユーザーの連携済みグループを作るには、表示された制御 URL に対して次を実行します。

```sh
curl -X POST <表示された制御 URL>/group -d '{"userId":"U…"}'
```

通し試験は `pnpm run e2e` です。手順は [docs/e2e.md](docs/e2e.md) にあります。

### 本番に出す

`cloudflare.config.ts` が Worker の設定を持ちます。Worker 名、`domains`、`triggers.email` のアドレス、D1 の `name` を自分の値に書き換えてください。アカウント ID と D1 の `id` はこのファイルに書きません。次の 3 つの環境変数で渡します。

| 環境変数 | 中身 |
|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare のアカウント ID。`cf` 自身もアカウントを取るコマンドでこれを読みます |
| `D1_DATABASE_ID` | D1 の UUID |
| `VITE_LIFF_ID` | 公開済みの LIFF ID。ミニアプリのバンドルと Worker の `MINIAPP_LIFF_ID` の両方に入ります |

3 つとも無いときはローカル開発の既定値で動くので、`pnpm run dev`、`pnpm run e2e`、`pnpm run db:migrate:local` に本番の値は要りません。

```sh
cf auth login
export CLOUDFLARE_ACCOUNT_ID=<アカウント ID>
cf d1 create --name <D1 の名前> --primary-location-hint apac
export D1_DATABASE_ID=<表示された UUID>
cf d1 migrations apply "$D1_DATABASE_ID"
VITE_LIFF_ID=<公開済みの LIFF ID> cf build
cf deploy --prebuilt --secrets-file <秘密を書いた JSON のパス>
```

Cloudflare 側では、ドメインに Email Routing をオンボードします。Catch-all rule は、`cloudflare.config.ts` の `triggers.email` から `cf deploy` が作ります。Worker は届いたメールを読まずにすべて拒否します。この設定は、以前の中継アドレスに届くメールを黙って捨てず、送り手に拒否を返すために残しています。

LINE 側では、Messaging API チャネルの Webhook URL を `https://<自分のドメイン>/webhook` にします。末尾に `/` は付けません。「Webhook の利用」と「Webhook の再送」をオンにし、「応答メッセージ」と「あいさつメッセージ」をオフにします。ミニアプリのエンドポイント URL は `https://<自分のドメイン>/app/` で、Scope は `openid` だけにします。

秘密は 5 つあります。すべて `cloudflare.config.ts` で `bindings.secret()` として宣言してあるので、初回のデプロイで全部そろっていないと失敗します。

| 名前 | 取り出す場所 |
|---|---|
| `LINE_CHANNEL_SECRET` | Messaging API チャネルの「チャネル基本設定」 |
| `LINE_CHANNEL_TOKEN` | Messaging API チャネルの「Messaging API設定」の長期アクセストークン |
| `MINIAPP_CHANNEL_ID` | 公開済みの LIFF ID の、`-` より前の数字 |
| `CONNECTION_KEK` | `openssl rand -base64 32` で作る |
| `SESSION_KEY` | `openssl rand -base64 32` で作る |

秘密を書いた JSON はリポジトリの外に置き、権限を `600` にしてください。`MINIAPP_CHANNEL_ID` には、公開済みの LIFF ID の数字を入れます。「チャネル基本設定」に出る「チャネルID」は開発用の内部チャネルのものです。これを入れると、本番のミニアプリがログインを検証できません。

`CONNECTION_KEK` はパスワードマネージャーにも控えてください。これを変えると保存済みの接続情報がすべて読めなくなり、利用者は全員が連携をやり直します。`SESSION_KEY` を変えた場合は、ミニアプリのログインが切れるだけです。

全手順は [docs/setup.md](docs/setup.md) にあります。

## 開発

```sh
pnpm run typecheck
pnpm test               # vitest の 2 プロジェクト。unit は node、workers は workerd
```

新しい D1 のマイグレーションは `cf d1 migrations create <message>` で作ります。返信に使う AI ごとのアイコン（`public/icons/bot-muse.png`・`bot-grok.png`）は `uv run scripts/agent-icons.py` で作り直せます。

`workers` のテストは、送信 HTTP を `vi.spyOn(globalThis, "fetch")` で差し替えます。`ChatDO` はテストと同じアイソレートで動きます。`Date` は 10 日先に固定するので、アラームは `runDurableObjectAlarm` を通したときだけ走ります。

## ライセンス

[Business Source License 1.1](LICENSE) です。要点は次のとおりです。

- コードを読む、複製する、改変する、再配布する、本番以外で使う、のいずれも自由です。
- 本番で使ってよいという追加の許諾（Additional Use Grant）があります。ただし、このソフトウェアを第三者に hosted または embedded の形で提供し、ライセンサーのサービスと競合する場合は除きます。自分の組織の中で動かす分には、この除外は当たりません。
- 各バージョンは公開から 4 年後に Apache License 2.0 に切り替わります。
- BSL は OSI の定義するオープンソースライセンスではありません。

正確な条件は [LICENSE](LICENSE) が決めます。この節は要約です。

このまま同じ内容で有料サービスとして公開されると悲しいので、このライセンスにしています。一緒に運営したい、もっと自由度を高めてほしい、などのご提案は大歓迎です。X の [@webazarashi](https://x.com/webazarashi) に DM をください。

## 第三者の名称について

LINE は LINEヤフー株式会社の商標です。Muse、Grok、Cloudflare もそれぞれの権利者の商標です。このプロジェクトは、これらの企業とは提携も後援もありません。接続先のサービスの利用条件とデータの扱いは、各サービスと利用者の間の取り決めに従います。
