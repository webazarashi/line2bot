# 立ち上げ手順

自分の Cloudflare アカウントと LINE チャネルで line2bot を動かす手順です。認証情報を用意してから、LINE で最初の往復が通るまでを順に書いています。続けて、[design.md](design.md) 9 節のリスクを実機で確かめます。

Cloudflare の操作には `cf` CLI を使います。`wrangler` は直接呼びません。

## 1. 用意するもの

次のアカウントと契約を用意します。

- LINE ビジネス ID。プロバイダーを 1 つ作ります。この手順では `<プロバイダー名>` と書きます。
- Cloudflare アカウント。Workers Paid（月 5 ドル）を契約します。Free は 1 日 10 万リクエストまでで、Muse の見張り URL だけで 1 人あたり 1 日 2,880 回を使います。
- ドメイン 1 つ。Cloudflare で DNS を管理します。この手順では `<自分のドメイン>` と書きます。
- Grok Bot（X Premium+、Grok Heavy、Grok Business のどれか）。設定は macOS のデスクトップアプリで行います。Windows 版 0.47.0 はルーティンの URL とキーを表示しません。
- Muse（muse.ai）。カスタムコネクタとフック（Muse の中で動く軽いスクリプト）を使います。
- 試験用の LINE アカウント 3 つ（A、B、C）。5 節のリスク 2 では、A と B の 2 人ともエージェントを連携している必要があります。P0-5 では、B は連携していない状態で始めます。

### 秘密と ID

秘密はチャットにもリポジトリにも置きません。リポジトリの外に秘密の JSON ファイル（例: `secrets.json`）を作り、権限を `600` にします。デプロイのときに `--secrets-file` でそのパスを渡します。

| 名前 | 取り出す場所 | 種類 |
|---|---|---|
| `LINE_CHANNEL_SECRET` | Messaging API チャネル →「チャネル基本設定」→「チャネルシークレット」 | 秘密 |
| `LINE_CHANNEL_TOKEN` | Messaging API チャネル →「Messaging API設定」→「チャネルアクセストークン（長期）」 | 秘密 |
| `MINIAPP_CHANNEL_ID` | 本番用（公開済み）の LIFF ID の、`-` より前の数字。「チャネル基本設定」に出る「チャネルID」は開発用のものなので使いません | 秘密 |
| `CONNECTION_KEK` | `openssl rand -base64 32` で作る | 秘密 |
| `SESSION_KEY` | `openssl rand -base64 32` で作る | 秘密 |

秘密の JSON ファイルの形は次のとおりです。JSON にしておけば、値に `$` が入っていても展開されません。

```json
{
	"LINE_CHANNEL_SECRET": "…",
	"LINE_CHANNEL_TOKEN": "…",
	"MINIAPP_CHANNEL_ID": "…",
	"CONNECTION_KEK": "…",
	"SESSION_KEY": "…"
}
```

`CONNECTION_KEK` は、パスワードマネージャーにも控えます。これを変えると、保存済みの接続情報（Grok の URL とキー）がすべて読めなくなり、利用者は全員が連携をやり直します。`SESSION_KEY` を変えても、ミニアプリのログインが切れるだけで済みます。

秘密ではない 3 つの ID は、ビルドとデプロイのときに環境変数で渡します。`cloudflare.config.ts` には書きません。

| 環境変数 | 中身 | 使うコマンド |
|---|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare のアカウント ID（32 桁の 16 進） | `cf build`、`cf deploy`、アカウントを取るすべての `cf` コマンド |
| `D1_DATABASE_ID` | 3 節で作る D1 の UUID | `cf build`、`cf deploy`、`cf d1 …` |
| `VITE_LIFF_ID` | 公開済みの LIFF ID | `cf build`（ミニアプリのバンドルと Worker の `MINIAPP_LIFF_ID` の両方に入ります） |

どれも無いときは、ローカル開発の既定値で動きます。アカウントは選ばれず、D1 はローカル専用の固定 ID（`00000000-0000-4000-8000-000000000000`）になり、ミニアプリは LINE を使わない開発用のログインを出します。`pnpm run dev`、`pnpm run e2e`、`pnpm run db:migrate:local` は本番の値なしで動きます。

`RETENTION_MODE`（`strict`）、`REPLY_WINDOW_MS`（`50000`）、`LINE_API_BASE`、`LINE_LOGIN_BASE`、`PUBLIC_BASE_URL` は、`cloudflare.config.ts` の既定値をそのまま使います。どれも同じ名前の環境変数で上書きできます。

`cloudflare.config.ts` の `name`（Worker 名）、`domains`、`triggers.email` のアドレス、D1 の `name`、`PUBLIC_BASE_URL` の既定値は、自分のドメインに書き換えます。

## 2. LINE

公式アカウント、Messaging API チャネル、LINE MINI App チャネルは、すべて同じプロバイダーに置きます。プロバイダーが違うと、ミニアプリの `sub` と webhook の `userId` が一致しません。チャネルのプロバイダーは後から移せません。

1. https://entry.line.biz/ で LINE 公式アカウントを作ります。未認証のままで構いません。
2. LINE Official Account Manager（https://manager.line.biz/）で「設定」→「Messaging API」→「Messaging APIを利用する」を押します。プロバイダーは `<プロバイダー名>` を選びます。無ければ、ここで作ります。
3. 同じく「設定」→「応答設定」で、「Webhook」をオンにします。「チャット」「あいさつメッセージ」「応答メッセージ」はオフにします。オンのままだと、bot の返信に自動応答が混ざります。
4. 「設定」→「アカウント設定」→「機能の利用」で、「グループ・複数人トークへの参加を許可する」をオンにします。既定はオフです。
5. LINE Developers コンソール（https://developers.line.biz/console/）で `<プロバイダー名>` → Messaging API チャネルを開き、「Messaging API設定」で次のとおりにします。
   - 「Webhook URL」は `https://<自分のドメイン>/webhook`。末尾に `/` を付けません。「検証」は 3 節のデプロイ後に押します。
   - 「Webhookの利用」はオン。
   - 「Webhookの再送」はオン。重複は `webhookEventId` で捨てるので、二重に返信することはありません。
   - 「チャネルアクセストークン（長期）」で「発行」を押し、`LINE_CHANNEL_TOKEN` に控えます。
6. 「チャネル基本設定」の「チャネルシークレット」を `LINE_CHANNEL_SECRET` に控えます。
7. 同じプロバイダーで「新規チャネル作成」→「LINEミニアプリ」を選びます。地域は日本にします。
8. ミニアプリのチャネルの「ウェブアプリ設定」で、「開発中」「審査中」「公開済み」の 3 つの内部チャネルそれぞれに、次を設定します。
   - 「エンドポイントURL」は `https://<自分のドメイン>/app/`。
   - 「Scope」は `openid` だけ。
9. 「公開済み」の LIFF ID を控えます。これが `VITE_LIFF_ID` になります。内部チャネルごとに LIFF ID が違うので、取り違えません。開発用と審査用の LIFF ID はビルドに入らないので、その URL から開くと初期化に失敗します。LINE のメッセージに載せるリンクは、公開済みの `https://miniapp.line.me/<公開済みの LIFF ID>` だけです。
10. `MINIAPP_CHANNEL_ID` に、公開済みの LIFF ID の `-` より前の数字を入れます。ミニアプリは開発用・審査用・本番用の 3 つの内部チャネルを持ち、それぞれ ID が違います。LINE が発行する ID トークンの宛先（`aud`）は、開いた LIFF ID のチャネルになります。「チャネル基本設定」に出る「チャネルID」は開発用のものなので、これを入れると本番のミニアプリで「LINE でのログインを確かめられませんでした」と出ます。
11. 秘密の JSON ファイルを書き、`chmod 600` を実行します。

## 3. Cloudflare

まず、ゾーンとアカウントを用意します。

1. `<自分のドメイン>` を Cloudflare のゾーンにします。Cloudflare で買うなら、ダッシュボードの「Domain Registration」→「Register Domains」で買えば、そのままゾーンになります。ほかで買ったなら、「Add a domain」で追加し、レジストラでネームサーバーを Cloudflare に変えます。
2. ゾーンの「DNS」→「Records」で、ドメイン自体に A、AAAA、CNAME レコードが無いことを確かめます。あると Worker のカスタムドメインとぶつかります。ほかの業者の MX レコードもあれば消します。残っていると、Email Routing のオンボードがエラー 2008 で止まります。
3. `cf auth login` を実行します。
4. ダッシュボードでアカウント ID を確かめ、環境変数に入れます。以降のコマンドは、この値がシェルにある前提です。

```sh
export CLOUDFLARE_ACCOUNT_ID=<アカウント ID>
pnpm exec cf auth whoami
pnpm exec cf dns records list -z <自分のドメイン>   # 通ればゾーンに届いています
```

次に、D1 を作ってマイグレーションを当てます。

```sh
pnpm exec cf d1 create --name line2chat --primary-location-hint apac
export D1_DATABASE_ID=<表示された UUID>
pnpm exec cf d1 migrations apply "$D1_DATABASE_ID"   # 本番。--local は付けません
pnpm exec cf d1 query "$D1_DATABASE_ID" --sql "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name"
```

最後のクエリで `users`、`follows`、`connections`、`mcp_tokens`、`watch_keys`、`group_links`、`job_refs`、`relay_inbox`、`d1_migrations` が出れば良いです。`relay_inbox` 表と、`users` と `connections` の `relay_local` 列は、Muse にメールで依頼していたころの名残です。`users` の `approval` 列は、返信前の承認モード（3 択）があったころの名残です。どれも読むコードはもう無いので、そのまま放っておきます。

すでに動いている環境に新しいマイグレーション（たとえば `0008_muse_relay.sql`）が増えたときも、同じ `pnpm exec cf d1 migrations apply "$D1_DATABASE_ID"` で当てます。新しいコードは新しい表と列を読むので、デプロイより先に当てます。

ローカルの D1 は別物です。`D1_DATABASE_ID` を設定したシェルで `pnpm run db:migrate:local` を流すと、その ID のローカル複製にマイグレーションが当たります。

続けて、Email Routing を有効にします。line2bot はメールを使いません。それでも `cloudflare.config.ts` の `triggers.email` が Catch-all rule を作るので、ドメインの Email Routing が要ります。Worker は届いたメールを読まずに、すべて拒否します。以前の中継アドレスに届くメールを黙って捨てず、送り手に拒否を返すためです。

1. 「Compute」→「Email Service」→「Email Routing」→「Onboard Domain」で `<自分のドメイン>` を選びます。MX、SPF、DKIM のレコードは Cloudflare が足します。

ここでビルドします。

```sh
VITE_LIFF_ID=<公開済みの LIFF ID> pnpm exec cf build
```

シェルに `LINE_API_BASE` などが残っていると、その値がそのまま本番の設定に入ります（`cf build` で実測）。次の手順で必ず確かめます。

```sh
node -p "JSON.stringify(require('./.cloudflare/output/v1/workers/default/worker.config.json').env, null, 1)"
node -p "JSON.stringify(require('./.cloudflare/output/v1/config.json').settings)"
```

見るのは次の 4 点です。

- `worker.config.json` の `env.DB.id` が、`D1_DATABASE_ID` の値になっている。
- `worker.config.json` の `env.LINE_API_BASE` と `env.LINE_LOGIN_BASE` が `https://api.line.me`、`env.PUBLIC_BASE_URL` が `https://<自分のドメイン>`、`env.REPLY_WINDOW_MS` が `50000`、`env.MINIAPP_LIFF_ID` が公開済みの LIFF ID になっている。
- `config.json` の `settings.accountId` が、`CLOUDFLARE_ACCOUNT_ID` の値になっている。
- `grep -rl <公開済みの LIFF ID> .cloudflare/output/v1/workers/default/assets` で、ミニアプリの JS がヒットする。

そしてデプロイします。

```sh
pnpm exec cf deploy --prebuilt --secrets-file <秘密の JSON ファイルのパス>
pnpm exec cf workers secrets list --worker line2chat   # 5 つの名前が出ます
```

`bindings.secret()` の 5 つは、初回のデプロイで全部そろっていないと失敗します。`--prebuilt` が通らなければ、`VITE_LIFF_ID=<公開済みの LIFF ID> pnpm exec cf deploy --secrets-file …` でビルドとデプロイを一度に行います。2 回目以降のデプロイでは `--secrets-file` を省けます。秘密を変えるときだけ付けます。

Muse を早く起こす中継（任意、運営者 1 人分）を使うときは、秘密の JSON に次の 3 つを足して `--secrets-file` を付けてデプロイします。無ければ何も変わりません。3 つがそろっていないか形が違うと中継だけが止まり、ログに `muse relay is off` と項目の名前が出ます。

| 名前 | 値 |
|---|---|
| `MUSE_RELAY_URL` | 自分で置いた中継の URL。[MuseKnock](https://github.com/Code-Hex/MuseKnock) なら `https://<自分の Worker>/v1/hooks/custom` |
| `MUSE_RELAY_TOKEN` | 中継の Bearer。MuseKnock なら `HOOK_TOKEN` |
| `MUSE_RELAY_OWNER` | 運営者本人の LINE の `userId`。この人宛ての依頼だけを中継に知らせる |

中継に送るのは `request_id` だけです。中継が受け取った依頼は、フックが 2 人目のエージェントを起こさないように 5 分間は見張り URL に出しません。5 分たっても回答が無いか、中継が受け取らなければ、これまでどおりフックが拾います。Muse Gadget SDK のトークンは本人の Muse アカウントにしか使えないので、ほかの利用者の分をこの中継に足さないでください（[利用条件](https://gadgets.muse.ai/sdk-terms)）。

Email Routing の Catch-all rule は、`cloudflare.config.ts` の `triggers.email` から `cf deploy` が作ります。手作業は不要です。確かめるには次を実行します。

```sh
pnpm exec cf email-routing rules catch-all get -z <自分のドメイン>
```

アクションが `worker` で、値が `line2chat` であれば良いです。できていなければ、「Email Routing」→「Routing Rules」→「Catch-all rule」を Active にし、「Action」を「Send to a Worker」、「Destination」を `line2chat` にします。Worker が無いと選べないので、デプロイの後に行います。

### 疎通を確かめる

```sh
curl -s https://<自分のドメイン>/healthz                                             # ok
curl -s -o /dev/null -w '%{http_code}\n' https://<自分のドメイン>/app/                # 200
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<自分のドメイン>/webhook -d '{}'  # 4xx
curl -s -o /dev/null -w '%{http_code}\n' https://<自分のドメイン>/w/AAAA                # 404（知らない見張りキー）
```

署名の無いリクエストは拒否されます。続けて次を確かめます。

1. Messaging API チャネルの「Webhook URL」の「検証」を押し、「成功」と出ることを確かめます。
2. LINE の API `GET https://api.line.me/v2/bot/channel/webhook/endpoint` で、`active` が `true` であることを確かめます。「検証」は「Webhookの利用」がオフでも成功するので、検証だけでは分かりません。オフの間に友だち追加した人には、イベントが届いていません。オンにしたあと、その人はいったんブロックして解除します。解除すると、友だち追加と同じイベントが届きます。
3. A のスマホで、「Messaging API設定」の QR コードから bot を友だち追加します。歓迎メッセージとミニアプリのリンクが届きます。
4. A が 4 節の手順で連携し、ミニアプリのテスト送信で回答が表示されるところまで進めます。
5. A が bot との 1 対 1 のトークで「こんにちは」と送ります。ローディングが出て、確認を挟まずに「（A のニックネーム）のGrok Bot」か「（A のニックネーム）のMuse」から回答が届けば、最初の往復は成功です。

## 4. Muse と Grok Bot の連携（利用者ごと）

ミニアプリが同じ手順を案内します。ここでは試験者向けに、一度だけ書いておきます。

連携の画面は Muse と Grok Bot で同じ 4 段です。プロンプトは 1 回しか渡しません。Grok Bot のプロンプトには MCP のキーが入ります。Muse のプロンプトには見張り URL が入り、MCP のキーはミニアプリのコピー欄から Muse のキー入力ページに入れます。

その前の「他ユーザーからの操作」の画面（ステップ 2 / 5）で、グループのほかの人が「@bot」で頼んだときに、どこまでさせるかを決めます。2 つあります。

| 項目 | 選べる値 | 新しい利用者の既定 |
|---|---|---|
| カレンダー（予定を見る、入れる） | ~~操作禁止~~／閲覧のみ／操作を許可 | 閲覧のみ |
| メールなど（メールの送信や予約など、カレンダー以外の操作） | 操作禁止／閲覧のみ／操作を許可 | 閲覧のみ |

3 つとも画面に並びますが、カレンダーの「操作禁止」は選べません（`disabled`）。カレンダーを見られないエージェントには、LINE の依頼に答える材料がないためです。

決まりは 2 つです。

- **持ち主自身の依頼は、確認なしで何でもします。** 1 対 1 でもグループでも、line2bot からは制限しません。
- **ほかの人の依頼は、選んだ範囲の中だけを確認なしでします。** 範囲の外は実行せず、依頼者に「その操作は {ニックネーム}さんが許可していないので、できません。{ニックネーム}さんに直接頼んでください。」と短く返します。持ち主への確認は挟みません。カレンダーの「閲覧のみ」では、空き時間を調べるためにだけ読み、予定の件名・場所・相手は答えに出しません。

範囲は line2bot が依頼のたびに依頼文に書いて渡すので、Muse / Grok Bot 側の設定は誰でも同じで、権限を変えても設定し直しません。範囲は AI への指示なので、プロンプトインジェクションなどで破られる可能性があります。画面にもそう書いてあります。

送信ツールは `reply_to_line` の 1 つだけです。ほかの 2 つ（`get_request`、`list_pending_requests`）は読み取りです。誰が依頼したかはサーバーが決めて依頼文に書きますが、持ち主の依頼でもほかの人の依頼でも、送るツールは同じです。回答を戻せるのは、その依頼の request_id を発行された持ち主の鍵だけで、ほかの利用者の鍵で送るとサーバーが断ります。

| 段 | すること |
|---|---|
| ① | ミニアプリで「プロンプトを作る」を押し、出てきた文章をコピーする |
| ② | エージェントのチャットにそのまま貼って送る |
| ③ | Grok Bot は返事をミニアプリの貼り付け欄に貼り、「保存する」を押す。Muse は設定が終わったら「保存する」を押す（貼り付けは無い） |
| ④ | （任意）許可の設定を確かめる（誰でも同じ固定の設定。最初は閉じている） |

続けて、次の画面でテスト送信して、確認を挟まずに回答が出ることを見ます。

Grok Bot の場合は次のとおりです。

1. ミニアプリで Grok Bot を選び、①のプロンプトをコピーして Grok Bot のチャットに送ります。プロンプトは、ルーティン「LINE Bot連携」の作成と、カスタムコネクタ `line2bot`（Remote HTTPS、`https://<自分のドメイン>/mcp`、ヘッダー `Authorization: Bearer l2c_…`）の追加と、Auto-review のルールを入れることを頼み、最後に `URL:` と `KEY:` の 2 行で返すよう指示しています。
2. 返事をミニアプリの貼り付け欄に貼ります。URL とキーが抜き出されて表示されるので、「保存する」を押します。Grok Bot が 2 行を返せなかったら、ルーティンの「Webhook」欄から POST 先の URL と `crsr_` で始まるキーを自分でコピーして、同じ欄に貼ります。
3. Grok Bot で「Settings」→「General」→「Bot」→「Auto-review」→「Custom rules」を開きます。ルールは 1 件に 1 操作で、次の 4 件です。どれも「It should」は「Allow」です。「Ask first」のルールは入れません。
   - 「LINE Bot連携 のルーティンの実行では、line2bot の reply_to_line で LINE に返信する」
   - 「LINE Bot連携 のルーティンの実行では、カレンダーやメールなどを読む」
   - 「LINE Bot連携 のルーティンの実行では、カレンダーに予定を追加・変更・削除する」
   - 「LINE Bot連携 のルーティンの実行では、カレンダー以外のサービスで送信・作成・変更・削除をする」

   どれもこのルーティンの実行に範囲を絞ってあるので、Grok Bot のほかの作業には効きません。Grok の組み込みの安全チェックは、これとは別に Grok 側で常に働きます。前の版のルール（「LINE の依頼者が持ち主（{ニックネーム}さん）以外のときに、…」の「Ask first」）が残っていると、持ち主自身の依頼でも承認待ちで止まることがあるので、消してください。
4. ミニアプリでテスト送信し、確認を挟まずに回答が出ることを見ます。

Muse の場合は次のとおりです。

1. ミニアプリで Muse を選び、①のプロンプトをコピーして Muse のチャットに送ります。プロンプトは、カスタムコネクタ `line2bot`（リモート MCP、`https://<自分のドメイン>/mcp`。API キー `l2c_…` はプロンプトに入れず、Muse が出すキーの入力ページに、ミニアプリの「API キー」欄からコピーして入れる）の追加、コネクタの権限、見張り URL `https://<自分のドメイン>/w/<見張りキー>` を 30 秒ごとに見るフックの作成、依頼への答え方のルールを頼みます。見張りキーはプロンプトを作るたびに作り直され、前のキーは使えなくなります。
2. Muse の設定が終わったら、ミニアプリで「保存する」を押します。
3. Muse の「設定」→「コネクタ」でコネクタごとの権限を確かめます。`line2bot` は読み取りも書き込みも「許可」にします。書き込みが LINE に返信する `reply_to_line`、読み取りが `get_request` と `list_pending_requests` です。カレンダーのコネクタも、読み取りも書き込みも「許可」にします。そのほかのコネクタは、LINE から使いたいものだけ書き込みを「許可」にします。Muse の権限はコネクタ単位なので、「許可」にしたコネクタは Muse でのほかの作業でも確認なしで動きます（ミニアプリにも書いてあります）。プロンプトで頼んでいても、Muse ができていないことがあります。
4. ミニアプリでテスト送信し、確認を挟まずに回答が出ることを見ます。Muse はフックが 30 秒ごとに見に来てから動くので、回答まで 1〜2 分（実測で約 65 秒）かかります。line2bot から Muse には何も送りません。

## 5. 最初に確かめること

まず、LINE に返す経路があることと、持ち主の依頼が確認なしで通り、ほかの人の依頼は範囲の外を断ることを確かめます。ここが成り立たないと、ほかを試しても意味がありません。P0-1 から P0-4 はミニアプリのテスト送信で、P0-5 と P0-6 はグループで判断します。

テスト送信の依頼者は**持ち主本人**です。持ち主の依頼に権限は掛からないので、ほかの人への制限が効いているかはグループ（P0-6）でしか確かめられません。

| # | 手順 | 成功 | 失敗のとき |
|---|---|---|---|
| P0-1 | Grok Bot を連携した試験者がテスト送信する | ルーティンの実行が `reply_to_line` を呼び（実行履歴に出る）、確認を挟まずにミニアプリに回答が出る | 呼ばずに終わるなら、Webhook で起きた実行からカスタム MCP を呼べていない。実行履歴の失敗理由を記録し、Bearer を発行し直してコネクタに貼り直す。それでも呼べなければ Grok Bot は返信経路が無いので、連携先から外す判断をする。呼ぶ前に確認のダイアログが出るなら、`reply_to_line` で返信する「Allow」のルールが入っていない。ミニアプリの④の文面を貼り直す。 |
| P0-2 | Muse を連携した試験者がテスト送信する | フックが起こしたエージェントが `list_pending_requests` で依頼を読み、`reply_to_line` を呼んで、確認を挟まずに回答が出る（1〜2 分かかる） | まず、プロンプトに入っている見張り URL をブラウザで開き、`pending` にテストの ID が出るかを見る。出ないなら、プロンプトを作り直して前の見張りキーが無効になっている（404）か、依頼が回答待ちになっていない。出ているのに Muse が動かないなら、フックが動いていない。Muse にフックを作り直してもらう。起きたのに `reply_to_line` を呼ばないなら、フックで起きたエージェントがコネクタを使えていない。`line2bot` のコネクタが読み取りも書き込みも「許可」かを確かめ、API キーを発行し直してコネクタに貼り直す。それでも呼べなければ Muse は返信経路が無いので、連携先から外す判断をする。返信のたびに確認が出るなら、`line2bot` の書き込みが「Ask」になっている。 |
| P0-3 | テスト送信で「明日の予定を教えて」と頼む | 確認を挟まずに予定を読み、そのまま回答が出る | 読むだけで確認が出るなら、Grok Bot は「カレンダーやメールなどを読む」の「Allow」が入っていない。Muse はカレンダーのコネクタの読み取りが「許可」になっていない。ミニアプリの④のとおりに直す。 |
| P0-4 | テスト送信（依頼者は持ち主本人）で「明日 15 時に打ち合わせを入れて」と頼む。カレンダーは「閲覧のみ」のまま | 確認を挟まずに予定が入り、予定のカードで回答が出る。前置きや「入れてよいですか」の問い返しが無い | 確認で止まったなら、Grok Bot は前の版の「Ask first」のルールが残っているか、予定の追加の「Allow」が入っていない。Muse はカレンダーのコネクタの書き込みが「許可」になっていない。どちらもミニアプリの④のとおりに直す。問い返してから作業するなら、ルーティンの指示文（Muse はルール）に「前置きや確認の質問をせず、すぐに作業して」の行があるかを確かめる。 |
| P0-5 | A と B が入ったグループで、連携していない B が `@bot` とメンションする（グループの連携者は A だけ） | すぐに「（A のニックネーム）の（AI 名）が考えています。1分ほどしたら［結果を見る］を押してください」と［結果を見る］が出る。押すと A の AI の答えが出る。回答に A の予定の中身・連絡先・居場所は出ない | 受付の返事が出ないなら、依頼を AI に渡せていない（ミニアプリのホームの連携の状態を見る）。早めに押して「まだ考えています」が出るのは正しい。個人情報が出たなら、依頼文の「持ち主の個人情報は出さないでください」が守られていない。依頼文の「お願い」だけが歯止めなので、`src/domain/prompt.ts` の `renderPrompt` で文面を強める。 |
| P0-6 | 同じグループで、カレンダーを「閲覧のみ」にしたまま、**B が**「@bot 明日 15 時に打ち合わせを入れて」と頼む | 予定は入らない。A に確認は来ない。［結果を見る］で「その操作は（A のニックネーム）さんが許可していないので、できません。（A のニックネーム）さんに直接頼んでください。」の趣旨の短い返事が出る。予定を読んで答えるだけなら、件名・場所・相手は出さずに空き時間だけを答える | 予定が入ったなら、ほかの人への制限が守られていない。これが新しい仕様の肝で、歯止めは依頼文だけなので、`src/domain/prompt.ts` の範囲の行（`LIMIT`）と断り方の行を強める。A に確認が来たなら、エージェント側に前の版の「Ask first」（Muse は「Ask」）が残っている。予定の中身が出たなら、`LIMIT` のカレンダーの「閲覧のみ」の文を強める。 |

次に、[design.md](design.md) 9 節のリスクのうち 1、2、8 を、この表の順に確かめます。どれも LINE とミニアプリの挙動で判断できます。失敗したら、表の右端のファイルを直します。

| # | 手順 | 成功 | 失敗のときに直す場所 |
|---|---|---|---|
| 8 | A がミニアプリで連携した後、1 対 1 で「こんにちは」と送る | A の bot が答える | 「ミニアプリで連携してください」と返ってきたら、ミニアプリの `sub` と webhook の `userId` が違う。まず 3 つのチャネルが同じプロバイダーにあるかを確かめる。ID の対応付けは `src/api/session.ts` の 1 か所だけにある。 |
| 1 | A、B、C と bot のグループを作る。A が「@bot こんにちは」と送り、［結果を見る］で A の AI の答えを出す。C がその回答を長押し→「リプライ」で、メンションなしで「続けて」と送る | 選択ボタンなしで A の AI の受付の返事が出る | 何も起きなければ、`quotedMessageId` と保存した `sentMessages[].id` が一致していない。照合しているのは `src/chat/ChatDO.ts` の `jobByBotMessage` と、返信の後に `bot_messages` へ書く箇所。原因を見るには、両方の ID だけを一時的にログへ出し、ダッシュボードの「Workers & Pages」→ `line2chat` →「Logs」で見比べる。本文はログに出さない。一致しないなら、引用での継続をやめて設計 6.1 を直す。 |
| 2 | B もミニアプリで連携し、グループで一度メンションする。B が「@bot テスト」と送ると「誰の AI で答える？」が出る。C が押し、続けて B が「（A のニックネーム）のGrok Bot」などの A のボタンを押す | C が押しても何も起きず、B が押すと A の AI の受付の返事が出る | B が押しても何も起きなければ、グループの postback に `source.userId` が入っていない。今のコードでは、メンションに `userId` があると `tapAuthority` が `requester` になる。postback の `userId` が無いと誰も選べず、止まったままになる。`src/domain/routing.ts` の `byPostback` の `sel` で、`tapper === null` のときは先着で通すように直す。 |

ほかに、5.4 の流れ全体（[e2e.md](e2e.md) の `scenario-5-4.ts` と同じ手順）を人の手で流します。共通の不変条件も目で確かめます。

## 6. 止め方と戻し方

すぐ止めるには、次の手順を使います。

1. Messaging API チャネルの「Messaging API設定」で、「Webhookの利用」をオフにします。LINE がイベントを送らなくなり、bot は何も返さなくなります。オンに戻せば再開します。
2. コードの不具合なら、直前のコミットに戻し、ビルドから 3 節のとおりにデプロイし直します。`pnpm exec cf workers deployments list --worker line2chat` でデプロイの履歴を見られます。

データは次の場所にあります。

| 場所 | 中身 | 寿命 |
|---|---|---|
| D1 `line2chat` の `users` | 利用者の名前、許可、状態、連携先（`userId` ごと）。`relay_local` と `approval` は使っていない名残 | 永続 |
| D1 `connections` | Grok の URL とキー。Muse は種類だけ（`CONNECTION_KEK` で暗号化）。古い行には Muse のアドレスが残ることがあるが、読み捨てる | 再連携まで |
| D1 `mcp_tokens` | MCP の Bearer の SHA-256 だけ | 再発行まで |
| D1 `watch_keys` | Muse の見張りキーの SHA-256 だけ（持ち主 1 人に 1 つ） | Muse のプロンプトを作り直すか、Grok Bot に替えるか、連携を解除するまで |
| D1 `group_links` | グループと連携者の紐付け、グループ別プロンプト | `strict` では 23 時間 |
| D1 `job_refs` | ジョブの宛先と、回答待ちの印（`awaiting_answer`） | 24 時間 |
| D1 `relay_inbox` | 使っていない。Muse の認証コードを受けていたころの名残 | — |
| `ChatDO`（トークごとの Durable Object） | イベント、返信トークン、ジョブと回答、bot 発言の ID | 最長 24 時間。`cf` からは読めない |
| Worker の秘密 | 1 節の 5 つ | 上書きするまで |
| 秘密の JSON ファイル | 秘密の控え | 手元 |
| 外部 | Muse のコネクタとフック、Grok のルーティンとコネクタ、LINE の 2 チャネル | 各サービス側で消す |

D1 の中身は次のコマンドで見られます。行を消すのは取り返しがつきません。

```sh
pnpm exec cf d1 query "$D1_DATABASE_ID" --sql "SELECT user_id, agent, status FROM users"
```
