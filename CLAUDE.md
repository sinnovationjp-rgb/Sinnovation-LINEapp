# CLAUDE.md

Claude Codeがこのリポジトリで作業する際に毎回自動で読み込むプロジェクトコンテキストです。

## プロジェクト概要
LINE公式アカウントのLIFFを使ったスペース予約システム。ユーザーがLINE上から予約 → GASがスプレッドシートに仮登録しつつDiscordへ通知 → スタッフが承認画面で確認・確定 → LINEで確定通知 → 前日リマインドを自動送信、という流れを全コンポーネント無料枠で構築します。元の要件定義は`docs/spec.md`参照。

## アーキテクチャ
- フロントエンド: 素のHTML/CSS/JS。ビルドステップなし。GitHub Pagesで公開（HTTPS必須、LIFFの要件）。
- バックエンド: Google Apps Script (GAS) のWeb App一本（doGet/doPost）。
- DB: Googleスプレッドシート（予約管理台帳）。空き状況判定はスプレッドシートの確定済みデータのみで完結する（Googleカレンダーの空き状況は参照しない）
- 空き状況判定のルール: 1日あたりの合計人数（スペース合算）が40人（`DAILY_CAPACITY`、SheetService.js）に達していなければ「空きあり」とする粗めの目安表示。日付単位の判定のみでスペース・時間帯別の判定は行わない。最終的な可否はスタッフが承認画面で個別に判断する
- ラウンジ貸切: 予約フォームでラウンジを選ぶと「ご利用方法」（通常利用／貸切）を選べる。貸切はスペース列に`ラウンジ・スペース（貸切）`として記録し（列は増やさない）、承認画面・管理画面・通知・カレンダーにはその文字列がそのまま出る。料金は開始時刻で決める（18:00より前の開始は22,000円、18:00以降は33,000円、いずれも3時間）。表示用で会計は店頭。`getCharterPriceLabel_()`（Code.js）が通知文（Discord・LINE・メール・前日リマインド）に「貸切料金」の行を足す。貸切の予定はGoogleカレンダーに3時間で登録する（他は1時間）。**確定済み**の貸切がある時間帯（開始から3時間）と重なるラウンジの予約はフォームで選べず、`doPost`も拒否する（重なり判定は、新しい予約を貸切なら3時間・通常利用なら2時間いるものとして行う。`overlapsLoungeCharter_()`）。空き状況JSONは日付ごとに`charters: [{start, end}]`（0時からの分数）を返す。スタンディングと1日40名の判定は従来どおりで、通常利用どうしは同じ時間に何組でも入る（最終判断はスタッフ）。管理画面の「予約を追加」には重なりの制限をかけない。定数は`frontend/js/reserve-form.js`にも同じものがあり、変えるときは両方そろえる
- 料金表示（フォーム）: ラウンジのテーブルチャージ1,000円／お一人様、飲み放題「あり」は2時間 3,000円／人（`frontend/reserve.html`に直書き）。飲み放題の記録値は従来どおり「あり」「なし」
- 定休日（いつもの休み）: 日曜・祝日・年末年始（毎年12/30〜1/3、`年末年始休業`。2026-11にGASエディタで直接追加された修正をリポジトリに反映したもの）。`getClosedReason_()`（Code.js）が判定し、祝日はGoogleの「日本の祝日」カレンダー（`ja.japanese#holiday@group.v.calendar.google.com`）から`CalendarService.getJapaneseHolidays()`で取得する（6時間キャッシュ）。2024年頃から節分・七五三など祝日でない行事も同じカレンダーに入るようになったため、説明欄が「祝日」で始まるものだけを祝日として扱う。祝日の取得に失敗した場合は日曜のみで判定する。空き状況JSON（`getAvailability`）は定休日に`closed: true`と`closedReason`を返し、予約フォームのカレンダーは「休」と表示して選べない。`doPost`も定休日の予約を拒否する。管理画面の「予約を追加」は特別対応のため定休日でも登録できる
- 日ごとの受付（通常営業／休み／時間変更）: 管理画面のカレンダーで日付を押すと、右の日別パネルに「この日の受付」が出る（管理者のみ編集、`saveDaySetting(dateStr, {mode, times, reason}, sessionToken)`）。「休み」はその日の予約を受け付けない、「時間変更」は予約できる開始時刻を時刻ボタン（タップ・なぞって切り替え）で選ぶ。日曜・祝日・年末年始を「通常営業」にすれば、その日だけ開けられる。スプレッドシートの「受付設定」シート（日付・受付・予約できる時間・理由・更新者・更新日時、1日1行）に保存し、いつもどおりの状態に戻すと行を消す。判定は`getDayStatus_()`（Code.js）に一本化し、受付設定をいつもの定休日より優先する（時間変更で時間を1つも選ばない日は休み扱い）。空き状況JSONは休みなら`closed: true`／`closedReason: '休み'`（理由はスタッフ用なのでお客様には出さない）、時間変更の日は`times`（予約できる開始時刻）を返し、予約フォームはその日の時間プルダウンをこれに絞る。`doPost`も休みの日・受付しない時間を拒否する。すでに入っている予約は変更・キャンセルしない（日別パネルで赤く表示され、スタッフが日時変更などで対応する）。開始時刻の一覧は`RESERVATION_TIMES`（Code.js）と`frontend/js/calendar.js`の同名の定数にあり、変えるときは両方そろえる。管理画面のカレンダーのいつもの定休日はサーバーで判定した`baseClosed`を受け取って表示する
- 予約できる期間は今日から3か月後の同じ日まで（`BOOKING_MONTHS_AHEAD`、Code.js。その月に同じ日がなければ月末）。空き状況JSON（`doGet`）はこの期間の日付を返し、予約フォームのカレンダーはその月まで翌月ボタンで進める。`doPost`もこれより先の日付を拒否する（管理画面の「予約を追加」は制限なし）
- 1件の予約の人数は1〜40名（`MAX_HEADCOUNT`、Code.js。予約フォームの人数プルダウンも`frontend/js/calendar.js`の`MAX_HEADCOUNT`で40名まで表示する。管理者画面の人数上限・定員表示はサーバーの定数をテンプレートで受け取るので直書きしない。時間も15:00〜21:00の30分刻みのプルダウン）。`doPost`・管理画面の予約追加・人数変更のすべてで検証する
- カレンダー連携: 予約が承認・確定したタイミングでCalendarServiceがGoogleカレンダーに予定を登録する（確定記録の反映先としてのみ利用し、空き状況判定には使わない）
- 公式アカウントのチャット欄への新規予約の連絡: 予約フォームの送信が成功したら、`liff.sendMessages()`でお客様のLINEから公式アカウントのトークに予約内容（日時・人数・スペース・貸切料金・飲み放題・お名前・備考）を送る（`sendReservationToOfficialChat`、`frontend/js/reserve-form.js`）。LINE公式アカウントアプリのチャット欄に届き、スタッフに通知が出る。お客様が送る扱いなので月の送信通数（無料プラン200通）は使わない。LIFFアプリのスコープ`chat_message.write`が必要で、LINEアプリ内（`liff.isInClient()`）かつ1対1のトーク（`getContext().type === 'utou'`）から開いたときだけ送る（リッチメニューから開けば公式アカウントのトーク）。失敗しても予約は完了扱い。確定・キャンセルの連絡はDiscordのみ（スタッフ個人・グループへのLINE通知は通数を使うため採用していない）。公式アカウント側は応答設定で「チャット」をオンにしておく必要がある
- LINE送信履歴: システムが自動送信したLINEメッセージ（仮予約受付・確定・キャンセル・却下・日時変更・前日リマインド）は公式アカウントのチャット欄に表示されないため、`LineService.pushMessage(userId, text, { reservationId, kind })`が送信のたびに文面・結果・エラーをスプレッドシートの「LINE送信履歴」シートに記録する。管理画面の予約の詳細パネル「LINEで自動送信したメッセージ」にトーク風に表示する（`getLineMessageLog(id, sessionToken)`、管理者・閲覧者）。デバッグ用の送信は記録しない
- 通知: Discord Webhook（初期はSlack Webhookで代用可） / LINE Messaging API（仮予約受付時・確定時・キャンセル時・前日リマインド時、LINE UserId保持者向け） / MailApp（仮予約受付時・確定時・前日リマインド時、メールアドレス登録者向け）

### GAS側のルーティング設計
doGet/doPostは公開URLを1つしか持てないため、クエリパラメータで内部ルーティングします。

- `doGet(e)`: パラメータなし → 空き状況JSONを返す（フロントのfetch用）／`?page=approval&id=XXX` → HtmlServiceで承認画面(ApprovalPage.html)を返す／`?page=admin` → HtmlServiceで管理者画面(AdminPage.html)を返す
- `doPost(e)`: フロントからの仮予約データ受信専用
- 承認画面内の「承認」ボタンは`google.script.run.approveReservation(id, editedData)`でサーバー関数を直接呼ぶ（同一プロジェクト内なのでCORSも発生しない）

### 管理者画面（AdminPage.html）
- 予約一覧・ステータス別フィルタ・検索・詳細パネルからの承認/却下/キャンセル操作ができるスタッフ向け画面
- 権限は2段階（`admin`=管理者／`viewer`=閲覧者）。`getUserRole_(sessionToken)`が利用者のメールアドレスを特定し、スクリプトプロパティ`ADMIN_EMAILS`（管理者）・`VIEWER_EMAILS`（閲覧者、いずれもカンマ区切りのメールアドレス一覧）と照合する。`isAuthorizedAdmin_(sessionToken)`は`admin`ロールのみtrueを返し、却下/キャンセル・ユーザー管理などの操作系関数はすべてこれで保護する（各関数は最後の引数で`sessionToken`を受け取る）。閲覧者は一覧の閲覧のみで、画面上のボタンも表示されない（サーバー側でも操作は拒否される）。権限がない場合は一覧データを含まないログイン画面（AdminLoginPage.html）を返す
- 電話・店頭・SNSなどで受けた予約は、管理者画面右上の「予約を追加」からスタッフが直接登録できる（管理者のみ、`createReservationByAdmin(data, sessionToken)`）。「確定」で登録すると`SheetService.addProvisionalReservation`で行を追加した後に`approveReservation`を呼び、承認と同じ処理（カレンダー登録・Discord通知・メールアドレスがあれば確定メール）を行う。「仮予約」で登録するとDiscordに「【管理画面から追加】」付きの承認リンクを通知するだけで、お客様への仮予約受付メールは送らない（文面が「LINEでご連絡します」のため）。LINE UserIdは空になるのでLINE通知は飛ばない
- 管理者は予約の詳細パネルの日時横の「変更」から日時を変更できる（`updateReservationDatetime(id, 'yyyy-MM-ddTHH:mm', notifyLine, sessionToken)`、仮予約・確定のみ）。休みの日・時間外も選べる（注意は出る）。確定済みでカレンダーに予定があれば予定を移動し、Discordに「変更前 → 変更後」を通知する。「お客様にLINEで変更をお知らせする」にチェックがあり、LINE連携があれば`LineService.pushDatetimeChange`でお客様に知らせる（LINE送信履歴の種類は「日時変更」。月の送信通数を使う）。メールでは知らせない
- 管理者は予約の詳細パネルの人数横の「変更」から人数を変更できる（`updateReservationHeadcount(id, headcount, sessionToken)`、仮予約・確定のみ）。確定済みでカレンダーに予定がある場合は予定のタイトルも更新し、Discordに「○名 → ○名」と通知する。お客様への自動連絡はしない
- スタッフメモ（予約一覧シートの末尾列「スタッフメモ」）: お客様の「備考」とは別の社内向けメモ。承認画面・管理画面の「予約を追加」で入力でき、管理画面では一覧の「スタッフメモ」列（長い場合は省略表示、スマホでは全文）・カレンダー表示の日別一覧・詳細パネルに表示され、検索対象にも含まれる。管理者は詳細パネルからいつでも編集できる（`updateReservationStaffMemo(id, memo, sessionToken)`、管理者のみ、2000文字まで）。お客様・Discordには送らない。Googleカレンダーの予定の説明欄には備考とスタッフメモを載せ、確定済みならメモ編集時に説明欄も更新する
- 管理者・閲覧者の追加/削除/権限変更は、管理者画面右上の「ユーザーを管理」から行う（Googleドライブの共有ダイアログに似たUI）。`getAllUsers`/`addUser`/`removeUser`/`setUserRole`（すべて`isAuthorizedAdmin_()`で保護）がADMIN_EMAILS/VIEWER_EMAILSを読み書きする。管理者が0人になる操作（削除・閲覧者への降格）は拒否し、ロックアウトを防ぐ
- 本人確認は2通り。既存の1つのWebアプリデプロイ（「自分として実行」「全員（匿名を含む）」）で予約用・管理者用を兼用し、別デプロイは不要
  1. **sinnovation.jpのアカウント**: `Session.getActiveUser().getEmail()`でメールアドレスが取れるので、Googleにログインしていればそのまま開ける
  2. **Gmail等の社外アカウント**: 「自分として実行」のWebアプリでは、`Session.getActiveUser()`はスクリプト所有者と同じWorkspaceドメインのユーザーにしかメールアドレスを返さない（Googleの公式仕様。GASプロジェクトを共有しても変わらないことを2026-10-05に実機で確認済み）。そのため管理画面を開くとログイン画面が表示され、登録済みのアドレスを入力すると`requestAdminLoginLink()`がログイン用リンク（`?page=admin&session=<64桁のトークン>`）をメールで送る。トークンはスクリプトプロパティ`LOGIN_SESSION_<トークン>`に`{email, expiresAt}`として7日間保存され、画面からの操作のたびに`sessionToken`として送られる。権限は毎回ADMIN_EMAILS/VIEWER_EMAILSと照合し直すので、登録を削除すればトークンも即座に無効になる。未登録アドレスにはメールを送らないが応答は同じ（登録有無を推測させない）、同じアドレスへの送信は1分に1回まで。ログアウトボタン（`logoutAdminSession`）でトークンを削除できる。期限切れのセッションは新しいリンク発行時に掃除される。スクリプトプロパティ`LONG_LOGIN_EMAILS`（カンマ区切り）に載せたアドレスだけは、ログインリンクの有効期限が実質無期限（100年）になり、一度開いたURLをブックマークすれば以降はログイン操作なしで入れる（権限は毎回照合し直すので、ユーザー管理から削除すれば即座に無効。ADMIN_EMAILS/VIEWER_EMAILSへの登録は別途必要）
- **`WEB_APP_URL`（スクリプトプロパティ）**: ログインリンク・Discordの承認リンクに載せるWebアプリのURL。`ScriptApp.getService().getUrl()`は実際には開けないURLや、Workspaceドメイン限定の`/a/macros/<ドメイン>/`形式のURLを返すことが報告されており、社外の人がリンクを開けない恐れがあるため、`getWebAppUrl_()`はこのプロパティを優先する（未設定時は`getUrl()`の`/a/macros/<ドメイン>/`を`/macros/`に直して使う）。値は「デプロイを管理」に表示される`https://script.google.com/macros/s/〜/exec`形式のURL。`checkConfig()`で形式を確認できる

### google.script.runで呼べる関数（重要・セキュリティ）
Webアプリは`executeAs: USER_DEPLOYING`／`access: ANYONE_ANONYMOUS`でデプロイしているため、承認画面・管理者画面（ログイン不要の「アクセス権がありません」画面を含む）などHtmlServiceのページを開いた人なら誰でも、ブラウザの開発者ツールから`google.script.run.<関数名>()`で**名前の末尾が`_`でないすべてのトップレベル関数**を呼び出せ、スクリプト所有者の権限で実行される。トップレベル関数を追加するときは、必ず次のどれに当たるかを決めること。

- 内部ヘルパー → 名前の末尾を`_`にする（google.script.runからは呼べなくなるが、GASエディタの関数選択プルダウンにも表示されなくなる）
- 画面から呼ぶ公開API → 誰に呼ばれても安全に作る。操作系は`isAuthorizedAdmin_(sessionToken)`で保護する（`approveReservation`は承認リンクを知っていれば承認できる仕様、`requestAdminLoginLink`/`logoutAdminSession`はログイン画面用のため、例外的に管理者判定なし）
- GASエディタから手動実行する保守・診断用の関数（`checkConfig`、`createDailyTrigger`、`fixPhoneNumberLeadingZeros`、`debugLine*`など） → 先頭で`assertEditorRun_('関数名')`を呼ぶ
- トリガーのハンドラー（`sendReminders`、`archiveOldReservations`） → 先頭で`assertEditorOrTriggerRun_(e, '関数名')`を呼ぶ（エディタからの手動実行も可能）

ガードの仕組み（`Code.js`）: Webアプリ経由では`Session.getEffectiveUser()`が常にスクリプト所有者、`Session.getActiveUser()`が訪問者（匿名・社外なら空文字）になる。エディタからの実行では両者とも実行した本人で一致するため、一致しない場合は拒否する。トリガー実行時は`getActiveUser()`が取れる保証がないため、イベントオブジェクトの`triggerUid`が、このプロジェクトに登録済みで同じハンドラー名を持つトリガーのID（`Trigger.getUniqueId()`）と一致すれば許可する。ガードは拒否時に例外を投げるので、万一トリガー実行が拒否された場合もGASのトリガー失敗通知メールで気付ける。

### CORSの注意点（重要）
GASのWeb AppはOPTIONSプリフライトを正しく処理できません。フロントから`Content-Type: application/json`でPOSTするとプリフライトで失敗するので、`Content-Type: text/plain;charset=utf-8`でJSON文字列を送り、GAS側は`JSON.parse(e.postData.contents)`で受け取ってください。

### リマインドトリガー
時限トリガーは`clasp push`だけでは有効化されません。トリガー登録用のセットアップ関数（例: `createDailyTrigger()`）を用意し、GASエディタで初回のみ手動実行してください。

### アーカイブトリガー
予約一覧シートの行数肥大化によるパフォーマンス低下を防ぐため、180日以上前の確定済み/キャンセル済みデータ（仮予約は対象外）を`予約一覧_archive`シートへ毎月1日に自動退避する。リマインドトリガーと同様、`createArchiveTrigger()`をGASエディタで初回のみ手動実行してトリガー登録が必要。

## シークレット管理
GASは`.env`を使えません。Webhook URL、LINEチャネルアクセストークン、スプレッドシートID、カレンダーID（`CALENDAR_ID`）、管理者画面の許可メールアドレス一覧（`ADMIN_EMAILS`）、WebアプリのURL（`WEB_APP_URL`）は必ず`PropertiesService.getScriptProperties()`経由で読み込み、ソースコードに直書きしないこと。値自体はGASエディタの「プロジェクトの設定 > スクリプトプロパティ」から手動登録します。

### LINEチャネルアクセストークンの2つの登録方法
`LineService.getAccessToken_()`は以下の優先順位でトークンを取得する。
1. `LINE_CHANNEL_ACCESS_TOKEN`（Developers Consoleで発行する長期トークン）が設定されていればそれを使う
2. 未設定の場合、`LINE_CHANNEL_ID`と`LINE_CHANNEL_SECRET`から、送信のたびに15分だけ有効な「ステートレスなアクセストークン」を`https://api.line.me/oauth2/v3/token`経由で取得する（Developers Consoleでの発行操作・プロバイダーへのアクセス権限が不要）

後者は、Messaging APIチャネルが入っているプロバイダーへの管理者権限がない場合の代替手段として使える。

## ディレクトリ構成
README.mdの構成図を参照してください（gas/配下はclaspでプッシュする対象）。

## コーディング規約
- GAS側は関心事ごとにファイル分割（Code.js / SheetService.js / CalendarService.js / NotifyService.js / LineService.js / Trigger.js）
- NotifyService.jsはDiscordとSlackのWebhook形式差異を吸収する共通インターフェースにする
- NotifyService.send()は一時的な通信エラー・レート制限に備えて最大3回まで再送し（429はDiscordの`retry_after`に従って最大15秒待つ、5xx・通信エラーは2秒・4秒待つ、404/401など再送しても直らないエラーは即あきらめる）、それでも失敗した場合は`ADMIN_EMAILS`宛てにフォールバックメールを送って通知の見落としを防ぐ。フォールバックメールには失敗時のステータスコードと原因の説明が入る。Discord判定は`discord.com`/`discordapp.com`どちらのWebhook URLにも対応し、2000文字を超えるメッセージは切り詰める。Discord通知が届かない場合は、GASエディタから`debugDiscordWebhook()`を実行するとテスト送信の結果（ステータスと応答）が確認できる
- Discord（Slack）への通知には、お客様の電話番号・メールアドレスを含めない（新規予約通知・メール送信失敗アラートなど全通知。管理画面・承認画面での表示は問題ない）
- 外部API呼び出しは必ずtry/catchし、失敗時はログを残す
- メールアドレスは`normalizeEmail_()`（全角→半角・前後空白除去）してから`isValidEmail_()`で検証する（予約受付`doPost`・承認時の編集・管理画面の予約追加・ユーザー追加・ログインリンク要求の全箇所）。「@」の前はdocomo・auの古いアドレス（「..」や「@」直前の「.」）も実在するため緩め、ドメインは厳しめ。予約フォーム（`frontend/js/reserve-form.js`）にも同じ正規表現があり、変えるときは両方そろえる
- フロントは1画面1HTMLファイル。共通処理はjs/に切り出す

## 開発の進め方
TASKS.mdのPhase順に、1フェーズずつ実装→動作確認→次フェーズ、を繰り返してください。一度に複数フェーズをまとめて依頼しないこと。

## GitHub運用ルール
- main: 本番環境（GitHub Pagesと直結、直接pushしない）
- develop / feature/xxx: 開発ブランチ、PR経由でmainにマージ
- GitHub Pages公開設定はSettings > Pagesでmain（または/docs）を指定
- 発行されたURLをLINE DevelopersのLIFFエンドポイントURLに登録

## 進行中の作業メモ（引き継ぎ用）

開発者向けの詳しい仕様（「開発者向け仕様書」）と、開発の経緯・判断の理由・アカウントの所在・残作業（「齋藤稜太メモ」）は、リポジトリには置かずGoogleドキュメントで管理している（2026-11-10にGitHubから削除）。設計や運用を変えたら、ユーザーにこの2つの更新が必要な箇所を伝えること。リポジトリにこれらのファイルを再作成しないこと。

### 本番の公式LINEアカウントへの切り替え作業（2026-10-01 完了）
これまで開発に使っていたテスト用LIFF（`LIFF_ID = '2011404271-2LcJbLkK'`）を、実際に運用する公式アカウント「oO SPACE Niigata」（ベーシックID `@186lmmed`）に切り替える作業。**LINE確定通知の実機受信を確認し、完了。**
現在の本番LIFF ID: `2011811803-LPCWIDmb`（`frontend/js/liff-init.js`）。`@186lmmed`のMessaging APIチャネルと同一プロバイダー内に作成したLINE Loginチャネルのもの。

**ここまで完了したこと**
- LINE Official Account Manager（manager.line.biz）で `@186lmmed` のMessaging APIを有効化し、チャネルID・チャネルシークレットを取得済み
- 齋藤さんの権限で新規にLINE Loginチャネル「oO SPACE予約」を作成し、LIFFアプリを追加（LIFF ID: `2011761592-fPsPphNA`、エンドポイントURL: `https://sinnovationjp-rgb.github.io/Sinnovation-LINEapp/frontend/index.html`）→ `frontend/js/liff-init.js`の`LIFF_ID`をこの値に更新しmainにマージ済み
- `LineService.js`を修正し、`LINE_CHANNEL_ID`+`LINE_CHANNEL_SECRET`があれば送信の都度ステートレスなアクセストークン（15分有効、`https://api.line.me/oauth2/v3/token`）を取得できるようにした。これによりチャネルアクセストークンの発行だけは権限問題を回避できる見込み

**【訂正】プロバイダー不一致が実際にLINE通知を阻害することが判明（2026-10-01）**
- 以前「リンクされたLINE公式アカウント」設定は友だち追加オプションのUX機能だけで、プッシュ通知の可否とは無関係と判断し、プロバイダー不一致は問題ないと結論づけていたが、これは**誤りだった**
- 実際にデプロイ後の本番環境で検証した結果、「oO SPACE予約」LINE Loginチャネル（LIFF ID: `2011761592-fPsPphNA`）経由で取得したuserIdを使って`@186lmmed`へプッシュ送信すると、`status=400 {"message":"Failed to send messages"}`で失敗することを確認
- 原因を切り分けるためLineService.jsにデバッグ関数（`debugLineBotInfo`/`debugLineFriendStatus`）を追加して調査した結果:
  - `debugLineBotInfo`→チャネルID/SECRETは正しく`@186lmmed`（oO SPACE Niigata）を指している
  - 対象ユーザーは実際にLINEアプリ上で`@186lmmed`を友だち追加済み（リッチメニュー表示を目視確認）であるにもかかわらず
  - `debugLineFriendStatus`（`GET /v2/bot/profile/{userId}`）が`404 Not Found`を返す
  - → **LINEのuserIdはプロバイダーごとに異なる値が発行される仕様**であり、「oO SPACE予約」チャネルと`@186lmmed`のMessaging APIチャネルが別プロバイダーに属しているため、LIFFから取得したuserIdは`@186lmmed`の友だちリスト上のIDと一致しない（友だち追加という行為自体は正しくできていても、システム上は別人のIDとして扱われる）
- **結論**: LIFF（LINE Loginチャネル）を`@186lmmed`のMessaging APIチャネルと**同じプロバイダー内**に作り直さない限り、LINE通知は原理的に届かない。「リンク不要」は友だち追加プロンプト機能については正しいが、プロバイダーが別だとそもそもuserIdが一致しないため無関係に機能しない

**チャネルアクセストークンの対応状況（これは問題なし）**
- GAS（Space予約管理プロジェクト）のスクリプトプロパティに`LINE_CHANNEL_ID`・`LINE_CHANNEL_SECRET`（社長から取得、`@186lmmed`のMessaging APIチャネルのもの）を登録済み、ステートレストークン取得は`debugLineConnection`で動作確認済み（✅成功）
- 古い`LINE_CHANNEL_ACCESS_TOKEN`（siturt0330時代の値）はスクリプトプロパティから削除済み

**プロバイダー問題への対応（2026-10-01、解決済み）**
1. ✅ `@186lmmed`のMessaging APIチャネルと同一プロバイダー内に新しいLINE Loginチャネル＋LIFFアプリを作成（LIFF ID: `2011811803-LPCWIDmb`）
2. ✅ `frontend/js/liff-init.js`の`LIFF_ID`を更新してmainにマージ（フロントはGitHub Pages直結のためclasp deploy不要）
3. ✅ manager.line.biz（`@186lmmed`側）のリッチメニューのリンク先を新LIFF IDに差し替え
4. ✅ 新LIFF経由でテスト予約→承認し、LINEに「ご予約が確定しました」の通知が実機で届くことを確認（2026-10-01）
5. 旧LIFF（`2011761592-fPsPphNA`、別プロバイダー）由来のLINE UserIdが残っている過去の仮予約データがあれば、そのuserIdは新チャネルに対して引き続き無効（友だち判定404）なので、再承認が必要な場合は新しく予約し直してもらう必要がある

**残作業（軽微、いつでも可）**
- `fixPhoneNumberLeadingZeros`（GAS）の実行、`sendReminders`用トリガー（`createDailyTrigger`）がこのプロジェクトに登録されているかの確認（いずれもデプロイ不要、齋藤さん側で完結可能、未確認のまま）

**デバッグ用に追加した関数（LineService.js、本番コードには影響しない診断専用）**
- `debugLineConnection()`: アクセストークン取得の成否を確認
- `debugLineTestPushFromProperty()`: スクリプトプロパティ`DEBUG_TEST_USER_ID`の値へテスト通知を送信
- `debugLineBotInfo()`: 現在のチャネルID/SECRETが実際にどの公式アカウントを制御しているか確認
- `debugLineFriendStatus()`: `DEBUG_TEST_USER_ID`のuserIdが現在のチャネルから見て友だち扱いになっているか確認

### その他、確認が取れていない項目
- XSS修正（PR #30）の再テスト結果（管理者画面で`<img src=x onerror=...>`が実行されずテキスト表示になるか）
- `docs/test-checklist.md`の全項目の実施状況
- 保守・診断用関数へのガード追加（`assertEditorRun_`/`assertEditorOrTriggerRun_`）後、実機での確認（`docs/test-checklist.md`の「6. セキュリティ」「4. 前日リマインド」）。特に、`clasp push`＋デプロイ後の最初の朝9時の`sendReminders`トリガー実行が、GASの「実行数」画面で失敗になっていないか（トリガー経由の判定はtriggerUidの照合に頼っており、実機では未検証のため）。既存のトリガーはハンドラー名を変えていないので再登録は不要
