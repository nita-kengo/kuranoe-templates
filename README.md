# くらのえ 共通設定ひな形

新しい環境で開発を始める方は、受信箱の準備から最初の返信を受け取るまでを順に確認してください。[はじめに｜くらのえのアプリ開発を始める方へ](./START-HERE.md)

対応アプリが初回設定と指示更新に使う、日本語の配布用原本です。利用者のアカウントや文書IDは、アプリが端末内で差し込みます。

| 固定配布URL | 用途 |
| --- | --- |
| [profile-template.json](https://raw.githubusercontent.com/nita-kengo/kuranoe-templates/main/profile-template.json) | dotとの会話に渡す指示。形式1の `initial` または `update` に共通の `daily` を続ける。 |
| [chatgpt-template.json](https://raw.githubusercontent.com/nita-kengo/kuranoe-templates/main/chatgpt-template.json) | ChatGPTのカスタム指示に置く登録文と、本人の保存先一覧に置く「ChatGPT連携手順」。 |

障害に備える場合は、[バックアップと復元](./BACKUP-RESTORE.md)で、手元に残す控えと再開手順を確認してください。

## ChatGPT用の形式1

`registration` の `{{driveAccount}}` と `{{directoryId}}` に本人確認済みの値を差し込む。例は `reader@example.invalid` と `DEMO_DIRECTORY_ID`。登録文の両端の印を含めて案内し、既存の個人指示は残す。登録文の版は `registrationVersion`、配布物全体の版は `version`。個人の値や一覧が変わった場合も再生成する。

`sections` の各要素は安定した `id`、表示用の `title`、手順の `body` を持つ。次の表に従って本人が有効にした区画だけを、掲載順に生成する。個人ごとの許可や保存方式はローカルのアカウント・本人限定の一覧で照合する。配布物にある区画の追加は利用同意を意味しない。

| 区画ID | 選択条件 |
| --- | --- |
| common | 有効な連携が一つ以上ある |
| handoff.receive / handoff.send | アプリ→ChatGPT／ChatGPT→アプリがそれぞれ一つ以上有効。実行時もアプリ別・方向別の許可を確認する |
| handoff.broadcast | 全体宛てが有効で、対応する受信対象と記録形式が一致する |
| asayomi.drive | AsaYomi→ChatGPTが有効。Driveの当日記録を使う |
| asayomi.reply | asayomi.drive が有効 |
| asayomi.supplement | ChatGPT→AsaYomiの予定補足が有効 |
| profile.read | 本人が人格共有を有効にした場合、Driveの人格プロフィールを読む |
| profile.note | 人格共有と共通文書への申し送りを本人が許可。旧カレンダーへの同じ希望の二重記録は行わない |
| walkheading.receive / walkheading.send | WalkHeading→ChatGPT／ChatGPT→WalkHeadingがそれぞれ有効 |

カレンダーは予定参照専用。更新時は管理区画 asayomi.calendar と asayomi.legacyPreferences を明示的に取り除き、本人が許可したDrive経路のみ有効にする。旧文書や他の個人設定は保持する。空欄、改行入りの値、未展開の差し込み、未対応形式、取得失敗の場合は新しい文面を適用しない。機能がすべて無効なら連携設定を促さない。

## 既存設定への適用

本人の一覧にある「ChatGPT連携手順」の管理区画に、版・有効なアプリ・方向・保存方式と該当する本文を記録する。各アプリは自分の同意状態だけを変更できる。既知の他アプリの本文を更新する場合も、その本人が確認した有効状態を使う。重複区画、内容の取得失敗、未対応の版があれば該当部分の更新を止める。未知の区画、個人のメモ、用途別の保存先ID、既存の受信設定は保持する。文書版を照合し、競合時は読み直して差分を適用する。

通常の手順更新は対応アプリのいずれか一つで一覧に反映する。短い登録文が同じであれば貼り直しは不要。dotは初回と既存予約更新を区別し、更新では同じ予約の時刻・稼働状態を保持する。利用者本人が行う登録・設定適用、Android実機での音声連携の確認は別の手順となる。

版ごとの内容はGitのコミット履歴で確認できる。配布時は両ファイルを同じコミットで検証し、修正や復旧では以前の互換本文に新しい版を付けて固定URLへ反映する。
