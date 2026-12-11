# 立ち上げ手順

自分の Cloudflare アカウントと LINE チャネルで line2bot を動かす手順です。認証情報を用意してから、LINE で最初の往復が通るまでを順に書いています。続けて、[design.md](design.md) 9 節のリスクを実機で確かめます。

Cloudflare の操作には `cf` CLI を使います。`wrangler` は直接呼びません。

## 1. 用意するもの

次のアカウントと契約を用意します。

- LINE ビジネス ID。プロバイダーを 1 つ作ります。この手順では `<プロバイダー名>` と書きます。
- Cloudflare アカウント。Workers Paid（月 5 ドル）を契約します。任意の宛先にメールを送るには Workers Paid が要ります。Free では Muse への依頼メールが届きません。
- ドメイン 1 つ。Cloudflare で DNS を管理します。この手順では `<自分のドメイン>` と書きます。
- Grok Bot（X Premium+、Grok Heavy、Grok Business のどれか）。設定は macOS のデスクトップアプリで行います。Windows 版 0.47.0 はルーティンの URL とキーを表示しません。
- Muse（muse.ai）と Muse Mail の `@muse.ai` アドレス。
- 試験用の LINE アカウント 3 つ（A、B、C）。5 節の 2 では、A と B の 2 人ともエージェントを連携している必要があります。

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

`CONNECTION_KEK` は、パスワードマネージャーにも控えます。これを変えると、保存済みの接続情報（Muse のアドレス、Grok のキー）がすべて読めなくなり、利用者は全員が連携をやり直します。`SESSION_KEY` を変えても、ミニアプリのログインが切れるだけで済みます。

秘密ではない 3 つの ID は、ビルドとデプロイのときに環境変数で渡します。`cloudflare.config.ts` には書きません。

| 環境変数 | 中身 | 使うコマンド |
|---|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare のアカウント ID（32 桁の 16 進） | `cf build`、`cf deploy`、アカウントを取るすべての `cf` コマンド |
| `D1_DATABASE_ID` | 3 節で作る D1 の UUID | `cf build`、`cf deploy`、`cf d1 …` |
| `VITE_LIFF_ID` | 公開済みの LIFF ID | `cf build`（ミニアプリのバンドルと Worker の `MINIAPP_LIFF_ID` の両方に入ります） |

どれも無いときは、ローカル開発の既定値で動きます。アカウントは選ばれず、D1 はローカル専用の固定 ID（`00000000-0000-4000-8000-000000000000`）になり、ミニアプリは LINE を使わない開発用のログインを出します。`pnpm run dev`、`pnpm run e2e`、`pnpm run db:migrate:local` は本番の値なしで動きます。

`RETENTION_MODE`（`strict`）、`REPLY_WINDOW_MS`（`50000`）、`LINE_API_BASE`、`LINE_LOGIN_BASE`、`PUBLIC_BASE_URL`、`MAIL_DOMAIN`、`MUSE_MAIL_DOMAINS`（`muse.ai,meta.com`）は、`cloudflare.config.ts` の既定値をそのまま使います。どれも同じ名前の環境変数で上書きできます。`MUSE_MAIL_DOMAINS` は 5 節の P0-0 で確かめて、違っていれば直します。

`cloudflare.config.ts` の `name`（Worker 名）、`domains`、`triggers.email` のアドレス、D1 の `name`、`PUBLIC_BASE_URL` と `MAIL_DOMAIN` の既定値は、自分のドメインに書き換えます。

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
2. ゾーンの「DNS」→「Records」で、ドメイン自体に A、AAAA、CNAME レコードが無いことを確かめます。あると Worker のカスタムドメインとぶつかります。ほかの業者の MX レコードもあれば消します。残っていると、メールのオンボードがエラー 2008 で止まります。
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

最後のクエリで `users`、`follows`、`connections`、`mcp_tokens`、`group_links`、`job_refs`、`relay_inbox`、`d1_migrations` が出れば良いです。`users` には `approval` 列があり、既定は `others`（自分の依頼は自動で返し、ほかの人の依頼だけ確認する）です。

ローカルの D1 は別物です。`D1_DATABASE_ID` を設定したシェルで `pnpm run db:migrate:local` を流すと、その ID のローカル複製にマイグレーションが当たります。

続けて、メールを有効にします。

1. 「Compute」→「Email Service」→「Email Routing」→「Onboard Domain」で `<自分のドメイン>` を選びます。MX、SPF、DKIM のレコードは Cloudflare が足します。
2. 「Compute」→「Email Service」→「Email Sending」→「Onboard Domain」で同じドメインを選びます。`cf-bounce` の MX と SPF、DKIM、`_dmarc`（`p=reject`）のレコードが自動でできます。
3. 本番の前に、Email Sending の 1 日の送信上限の引き上げを申請します。新しいアカウントは上限が低めから始まります。上限に達すると Muse への依頼メールが拒否され、LINE には「混み合っています」と返ります。申請の方法は https://developers.cloudflare.com/email-service/platform/limits/ の「Need a higher limit?」にあります。試験の間は不要です。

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
```

署名の無いリクエストは拒否されます。続けて次を確かめます。

1. Messaging API チャネルの「Webhook URL」の「検証」を押し、「成功」と出ることを確かめます。
2. LINE の API `GET https://api.line.me/v2/bot/channel/webhook/endpoint` で、`active` が `true` であることを確かめます。「検証」は「Webhookの利用」がオフでも成功するので、検証だけでは分かりません。オフの間に友だち追加した人には、イベントが届いていません。オンにしたあと、その人はいったんブロックして解除します。解除すると、友だち追加と同じイベントが届きます。
3. A のスマホで、「Messaging API設定」の QR コードから bot を友だち追加します。歓迎メッセージとミニアプリのリンクが届きます。
4. A が 4 節の手順で連携し、ミニアプリのテスト送信で回答が表示されるところまで進めます。
5. A が bot との 1 対 1 のトークで「こんにちは」と送ります。ローディングが出て、承認の後に「（A の bot 名）さんのbot」から回答が届けば、最初の往復は成功です。

## 4. Muse と Grok Bot の連携（利用者ごと）

ミニアプリが同じ手順を案内します。ここでは試験者向けに、一度だけ書いておきます。

ミニアプリの流れは Muse と Grok Bot で同じ 5 段です。プロンプトは 1 回しか渡しません。MCP のキーも中継アドレスも、そのプロンプトの中に入っています。

その前の画面で「返信する前の確認」を選びます。3 つあります。

| 設定 | 動き |
|---|---|
| 毎回確認する | 誰の依頼でも、返信の前に持ち主の確認が届く |
| 自分の依頼は自動で返し、ほかの人の依頼だけ確認する（既定） | 持ち主自身の依頼はそのまま返り、ほかの人の依頼だけ確認が届く |
| すべて自動で返す | 確認なしで返る。選ぶときに警告が出る |

確認はエージェント側の機能で行います。line2bot は承認の画面を作らず、push も使いません。設定に合わせて、ミニアプリの④の案内と①のプロンプトの文面が変わります。設定はホームの「返信する前の確認」からあとで変えられます。

どの設定でも、持ち主以外の依頼を持ち主用の送信ツール `reply_to_line_asked_by_owner` で送ることはできません。誰が依頼したかはサーバーが決めていて、合わないツールは拒否されます。確認を外しうるのは持ち主用のツールの側だけなので、グループのほかの人の依頼が確認なしで通ることはありません。

| 段 | すること |
|---|---|
| ① | ミニアプリで「プロンプトを作る」を押し、出てきた文章をコピーする |
| ② | エージェントのチャットにそのまま貼って送る |
| ③ | エージェントの返事をミニアプリの貼り付け欄に貼り、「保存する」を押す |
| ④ | 承認の設定を確かめる（選んだ設定どおりになっているか） |
| ⑤ | テスト送信して、承認してから回答が出ることを見る |

Grok Bot の場合は次のとおりです。

1. ミニアプリで Grok Bot を選び、①のプロンプトをコピーして Grok Bot のチャットに送ります。プロンプトは、ルーティン「LINE Bot連携」の作成と、カスタムコネクタ `line2bot`（Remote HTTPS、`https://<自分のドメイン>/mcp`、ヘッダー `Authorization: Bearer l2c_…`）の追加を頼み、最後に `URL:` と `KEY:` の 2 行で返すよう指示しています。
2. 返事をミニアプリの貼り付け欄に貼ります。URL とキーが抜き出されて表示されるので、「保存する」を押します。Grok Bot が 2 行を返せなかったら、ルーティンの「Webhook」欄から POST 先の URL と `crsr_` で始まるキーを自分でコピーして、同じ欄に貼ります。
3. Grok Bot で「Settings」→「General」→「Bot」→「Auto-review」→「Custom rules」を開きます。「When Grok Bot wants to」にミニアプリの文面を貼り、「It should」は「Ask first」にします。ルールの数は選んだ設定で決まります。「毎回確認する」なら 2 件（送信ツールごとに 1 件）、既定なら `reply_to_line_asked_by_someone_else` の 1 件、「すべて自動で返す」なら 0 件です。ミニアプリが貼る文面をそのまま出します。これをしないと、持ち主の確認なしに LINE へ返信が送られます。
4. ミニアプリでテスト送信し、Grok Bot の承認カードで「Allow」を押します。ルーティンから出たカードは 30 分で失効します。

Muse の場合は次のとおりです。

1. Muse に頼んで Muse Mail の `@muse.ai` アドレスを作ります。
2. ミニアプリで Muse を選び、①のプロンプトをコピーして Muse のチャットに送ります。プロンプトは、カスタムコネクタ `line2bot`（リモート MCP、`https://<自分のドメイン>/mcp`、API キー `l2c_…`）の追加と書き込みを「Ask」にすること、Muse Mail の認証済み送信元に中継アドレス `m-…@<自分のドメイン>` を足すこと、最後に `MUSE_MAIL:` の 1 行で返すことを指示しています。中継アドレスはプロンプトを作った時点で有効になっているので、保存より先に認証してよいです。
3. Muse が中継アドレスを足すと、6 桁の認証コードがミニアプリに大きく出ます（届いてから 15 分）。それを Muse に伝えます。
4. 返事をミニアプリの貼り付け欄に貼ります。`@muse.ai` のアドレスが抜き出されるので、「保存する」を押します。
5. Muse の「設定」→「コネクタ」→`line2bot` の権限を確かめます。`reply_to_line_asked_by_owner` と `reply_to_line_asked_by_someone_else` が書き込み、`get_request` と `list_pending_requests` が読み取りです。読み取りは許可のままでよいです。書き込みは選んだ設定で決まります。「毎回確認する」なら両方「Ask」、既定ならツールごとに選べれば `reply_to_line_asked_by_someone_else` だけ「Ask」（選べなければ書き込みをすべて「Ask」にします。その場合は自分の依頼でも確認が届き、「毎回確認する」と同じ動きになります）、「すべて自動で返す」なら許可のままです。プロンプトで頼んでいても、Muse ができていないことがあります。
6. ミニアプリでテスト送信し、Muse の承認カードで送信を許可します。Muse のメール返信は LINE に届きません（中継アドレス宛てのメールは認証コード以外を捨てます）。

## 5. 最初に確かめること

まず、LINE に返す経路があることを確かめます。ここが成り立たないと、ほかを試しても意味がありません。どれもミニアプリのテスト送信で判断できます。

| # | 手順 | 成功 | 失敗のとき |
|---|---|---|---|
| P0-0 | Muse の認証メールの実際の From ドメインを確かめる。自分のアドレスを Muse Mail の認証済み送信元に登録したときに届いた認証メールのヘッダーを見る。手元に無ければ、試験者が中継アドレスを Muse Mail に追加した後に、Cloudflare ダッシュボードの Email Routing のアクティビティログで中継アドレス宛てのメールの From を見る | From のドメインが `MUSE_MAIL_DOMAINS`（既定 `muse.ai,meta.com`）にあり、中継アドレスを追加するとミニアプリに 6 桁のコードが出る | 一覧に無いドメインから届いた認証メールは黙って捨てられ、ミニアプリにコードが出ない。`MUSE_MAIL_DOMAINS=muse.ai,meta.com,<そのドメイン>` を付けてデプロイし直す（`cloudflare.config.ts` は `process.env` の値を既定値より優先する）。件名が「Museメール認証コードは******です」と違っても捨てられるので、`src/email/relay-inbox.ts` の `VERIFICATION_SUBJECT` を実物に合わせる。 |
| P0-1 | Grok Bot を連携した試験者がテスト送信する | ルーティンの実行が `reply_to_line_asked_by_owner` を呼ぶ（実行履歴に出る） | 呼ばずに終わるなら、Webhook で起きた実行からカスタム MCP を呼べていない。実行履歴の失敗理由を記録し、Bearer を発行し直してコネクタに貼り直す。それでも呼べなければ Grok Bot は返信経路が無いので、連携先から外す判断をする。もう一方の送信ツールを呼んで断られているなら、ルーティンの指示文が古い。ミニアプリで連携をやり直す。 |
| P0-2 | Muse を連携した試験者がテスト送信する（「メールで届ける」） | メールから起きたタスクが `reply_to_line_asked_by_owner` を呼ぶ | 呼ばないなら、メールで起きたタスクからコネクタを使えていない。「定期タスクで取りに来てもらう」に切り替えて同じことを確かめる（コードは変えない）。 |
| P0-3 | 「返信する前の確認」を「毎回確認する」にして P0-1 と同じテストをし、Grok Bot の承認を見る | 承認カードが出て、「Allow」を押すまでミニアプリに回答が出ない | 承認なしで届いたら、Auto-review のルールが送信ツールに効いていない。ルールの文面にツール名 `reply_to_line_asked_by_owner` を入れて書き直す。既定の設定ではテスト送信（持ち主自身の依頼）に承認は付かないので、この確認は「毎回確認する」で行う。 |
| P0-4 | 「返信する前の確認」を「毎回確認する」にして P0-2 と同じテストをし、Muse の承認を見る | 書き込みアクションを「Ask」にしてあれば、承認するまで回答が出ない | 承認なしで届いたら、Muse がツール注釈（`readOnlyHint: false`）を書き込みと見ていない。コネクタ権限を「Deny」にして試し、Muse に確認する。 |
| P0-5 | Muse の「設定」→「コネクタ」→`line2bot` の権限で、ツール 1 つずつに「Ask」を選べるかを見る | `reply_to_line_asked_by_someone_else` だけを「Ask」にでき、`reply_to_line_asked_by_owner` は許可のままにできる | 選べないなら、既定の設定でも書き込みをすべて「Ask」にするしかなく、自分の依頼でも確認が届く（「毎回確認する」と同じ動き）。ミニアプリとプロンプトはすでにそう案内しているので、コードは変えない。分かった結果を `docs/design.md` 7 節に書き足す。 |
| P0-6 | 「返信する前の確認」を既定（自分の依頼は自動）にして、A と B が入ったグループで、連携していない B が `@bot` とメンションする（グループの連携者は A だけ） | A のエージェントに承認が出て、A が許可するまで LINE に返信が出ない。A 自身がメンションしたときは承認なしで返る | 承認なしで B への返信が出たなら、`reply_to_line_asked_by_someone_else` にルールが効いていない。ルールの文面をミニアプリの手順④から貼り直す。逆に A 自身の依頼にも承認が出るなら、Muse でツールごとの権限を選べていない（P0-5）。エージェントが「持ち主用のツールで断られた」と言うのは正しい動きで、もう一方のツールで送り直せば届く。 |

次に、[design.md](design.md) 9 節のリスクのうち 1、2、8 を、この表の順に確かめます。どれも LINE とミニアプリの挙動で判断できます。失敗したら、表の右端のファイルを直します。

| # | 手順 | 成功 | 失敗のときに直す場所 |
|---|---|---|---|
| 8 | A がミニアプリで連携した後、1 対 1 で「こんにちは」と送る | A の bot が答える | 「ミニアプリで連携してください」と返ってきたら、ミニアプリの `sub` と webhook の `userId` が違う。まず 3 つのチャネルが同じプロバイダーにあるかを確かめる。ID の対応付けは `src/api/session.ts` の 1 か所だけにある。 |
| 1 | A、B、C と bot のグループを作る。A が「@bot こんにちは」と送り、A の bot が答える。C がその回答を長押し→「リプライ」で、メンションなしで「続けて」と送る | 選択ボタンなしで A の bot が答える | 何も起きなければ、`quotedMessageId` と保存した `sentMessages[].id` が一致していない。照合しているのは `src/chat/ChatDO.ts` の `jobByBotMessage` と、返信の後に `bot_messages` へ書く箇所。原因を見るには、両方の ID だけを一時的にログへ出し、ダッシュボードの「Workers & Pages」→ `line2chat` →「Logs」で見比べる。本文はログに出さない。一致しないなら、引用での継続をやめて設計 6.1 を直す。 |
| 2 | B もミニアプリで連携し、グループで一度メンションする。B が「@bot テスト」と送ると「誰のbotで答える？」が出る。C が押し、続けて B が「A さんのbot」を押す | C が押しても何も起きず、B が押すと A の bot が答える | B が押しても何も起きなければ、グループの postback に `source.userId` が入っていない。今のコードでは、メンションに `userId` があると `tapAuthority` が `requester` になる。postback の `userId` が無いと誰も選べず、止まったままになる。`src/domain/routing.ts` の `byPostback` の `sel` で、`tapper === null` のときは先着で通すように直す。 |

ほかに、5.4 の流れ全体（[e2e.md](e2e.md) の `scenario-5-4.ts` と同じ手順）を人の手で流します。共通の不変条件も目で確かめます。

## 6. 止め方と戻し方

すぐ止めるには、次の手順を使います。

1. Messaging API チャネルの「Messaging API設定」で、「Webhookの利用」をオフにします。LINE がイベントを送らなくなり、bot は何も返さなくなります。オンに戻せば再開します。
2. メールも止めるなら、「Email Routing」→「Routing Rules」で Catch-all rule を無効にします。
3. コードの不具合なら、直前のコミットに戻し、ビルドから 3 節のとおりにデプロイし直します。`pnpm exec cf workers deployments list --worker line2chat` でデプロイの履歴を見られます。

データは次の場所にあります。

| 場所 | 中身 | 寿命 |
|---|---|---|
| D1 `line2chat` の `users` | 利用者の名前、権限、確認の設定、状態、連携先、中継アドレス（`userId` ごと） | 永続 |
| D1 `connections` | Muse のアドレス、Grok のキー（`CONNECTION_KEK` で暗号化） | 再連携まで |
| D1 `mcp_tokens` | MCP の Bearer の SHA-256 だけ | 再発行まで |
| D1 `group_links` | グループと連携者の紐付け、グループ別プロンプト | `strict` では 23 時間 |
| D1 `job_refs` | ジョブの宛先 | 24 時間 |
| D1 `relay_inbox` | Muse の確認メール | 30 分 |
| `ChatDO`（トークごとの Durable Object） | イベント、返信トークン、ジョブと回答、bot 発言の ID | 最長 24 時間。`cf` からは読めない |
| Worker の秘密 | 1 節の 5 つ | 上書きするまで |
| 秘密の JSON ファイル | 秘密の控え | 手元 |
| 外部 | Muse の中継アドレスの認証とコネクタ、Grok のルーティンとコネクタ、LINE の 2 チャネル | 各サービス側で消す |

D1 の中身は次のコマンドで見られます。行を消すのは取り返しがつきません。

```sh
pnpm exec cf d1 query "$D1_DATABASE_ID" --sql "SELECT user_id, agent, status FROM users"
```
