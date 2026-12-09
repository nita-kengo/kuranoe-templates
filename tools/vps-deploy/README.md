# くらのえ共通VPS自動配備 1.0.1

DEV-046 の初回対象は ThreadDeck 0.4.2 以降です。登録したサービスごとに、専用ユーザーの systemd タイマーが約5分ごとに GitHub Actions を確認します。GitHub から VPS への接続や外部公開ポートは使いません。

## 初回導入

開発統括が VPS への初回配備を担当し、システム管理部門が閲覧権限、運用記録、復旧手順を確認します。ThreadDeck のブラウザへの初回ログインと送信の有効化は別作業です。自動配備を設定しても、送信停止中のアプリが勝手に送信を始めることはありません。

1. Ubuntu 24.04 の専用一般ユーザーで Python 3.12 以降、GitHub CLI（gh）、systemd ユーザーサービス、ログアウト後の常駐を用意します。既存の認証管理を使い、対象リポジトリだけの Actions と Contents の読み取りをサービスから利用できるようにします。認証情報は設定ファイル、配備物、送り状に含めません。
2. 最初だけ対象アプリの配備版を手動で設置します。ThreadDeck は 0.4.2 以降を使用し、配備版の README に従って初回照合まで確認してください。旧版で送信中の場合は処理終了を確認してから切り替えます。送信の再開は本人の設定に従います。
3. 取得した共通リポジトリの tools/vps-deploy ディレクトリで、下記のコマンドを同じ専用ユーザーで実行します。設定例の対象は nita-kengo/ThreadDeck の main と ThreadDeck VPS package に固定しています。初回照合が失敗した場合はタイマーを追加しません。

```sh
python3 -m unittest -v
bash install.sh threaddeck.json
systemctl --user list-timers kuranoe-deploy@threaddeck.timer
```

4. 最初の定期実行後、次の status で current と last を確認します。現在版と最新の成功版が同じ場合は unchanged です。更新がある場合は、実際の切替、正常照合、タイマーの次回予定まで確認して導入結果を記録します。

## 日常の運用

```sh
cd "$HOME/.local/share/kuranoe-deploy/threaddeck"
python3 deploy.py status profile.json
python3 deploy.py check profile.json
journalctl --user -u kuranoe-deploy@threaddeck.service -n 20 --no-pager
```

check は更新候補の確認のみです。配備結果と確認時刻はアプリの ~/.local/share/threaddeck/deploy.status.json、履歴は deploy.history.jsonl に保存します。ThreadDeck のローカル確認画面にも直近の状態を表示します。外部への通知や受信箱への書き込みは行いません。

| 操作 | 専用ユーザーでのコマンド |
| --- | --- |
| 次回以降の更新を一時停止 | `python3 deploy.py pause profile.json` |
| 次回から再開 | `python3 deploy.py resume profile.json` |
| 今すぐ更新確認・適用 | `systemctl --user start kuranoe-deploy@threaddeck.service` |
| 自動配備だけを解除 | `systemctl --user disable --now kuranoe-deploy@threaddeck.timer` |

一時停止は切替開始前までに反映されます。切替開始後は正常確認か復旧まで続行します。自動配備を解除する前に pending が false であることを確認してください。手動でアプリを停止するときは、先に自動配備を一時停止し、進行中の処理が終わるのを待ちます。

## 判定と復旧

- 登録したリポジトリ ID、ワークフロー ID・ファイル名、ブランチの最新 push が成功したときだけ対象にします。別ブランチ、手動実行、失敗、実行中、過去版、分岐した履歴、期限切れは適用しません。配備版が期限切れの場合は新しいコミットで作り直します。
- GitHub の ZIP ダイジェスト、内部の SHA256SUMS、REVISION、アプリ名、保存形式、サービス定義、同梱の verify を確認します。展開前に空き容量 1.5 GiB 超が必要です。配備物は ZIP 256 MiB、展開後 768 MiB までです。配備可否は信頼するリポジトリとビルド工程に依存します。main への変更権限を管理してください。
- 更新候補の変化を再確認し、deploy.pending.json を作ります。アプリが新規処理を止めて実行中の作業を終えるまで最大180秒待ちます。時間切れなら旧版を止めず、次回へ繰り越します。
- systemd で対象サービスだけを停止し、current の参照先を原子的に変更します。更新先のプロセス番号、版、待機状態、正常応答を最大100秒確認します。設定、データベース、ブラウザの保存先には触れません。初回確認が済むまでアプリは新規送信を開始しません。
- 起動失敗時は旧版を起動し直し、失敗版を再適用の対象から外します。復旧後は修正版を新しいコミットで配布してください。更新中にプロセスが中断した場合は次回に記録から復旧します。復旧確認も失敗した場合は recovery-required として待機を維持します。記録を削除せず、旧版の起動条件を調べ、原因解消後に同じサービスを再実行してください。履歴やデータの巻き戻しは行いません。
- 新旧の保存形式に互換性がない場合、サービス定義変更、共通配備ツール自体の変更は個別に計画します。旧版に戻せない移行を通常更新に含めないでください。自動配備の復旧判定は切替直後までです。運用中の障害は別途監視します。

## 他サービスを追加する場合

threaddeck.json を基にサービス別の設定を作成します。app はサービス専用の名前です。サービスごとに分離した一般ユーザーと、同一ユーザー内で重複しない unit、health_port を使用します。必要な処理は次のとおりです。

1. ビルドは ZIP に「artifact の値.tar.gz」と、対応する sha256sum 形式の SHA256SUMS を格納します。tar の先頭は app の値と同じディレクトリです。直下に REVISION（コミットの40桁 SHA）、RELEASE.json、SHA256SUMS、設定と同名のサービス定義、deploy.sh を入れます。RELEASE.json は contract が 1、app と storage が設定と同じ値の3項目です。bash deploy.sh verify は外部変更なしで整合性を検査し、失敗時に非ゼロを返します。
2. アプリは ~/.local/share/アプリ名/releases/コミットSHA に設置し、current シンボリックリンクから起動します。永続データはリリースの外に置きます。サービスは ~/.config/systemd/user に同一の定義を登録します。
3. current と同じ親の deploy.pending.json が存在する間は新規処理を保留し、処理中の作業だけを完了します。起動時からこの制御を適用します。127.0.0.1 の /health は正常なとき HTTP 200 と JSON の ok、pid、revision、draining、busy を返します。revision は起動時の版を保持し、draining は待機要求、busy は処理中の真偽です。PID は systemd の MainPID に合わせます。
4. 適合確認後、bash install.sh にそのサービスの設定ファイルを渡します。設定を追加していないアプリには配備しません。

参考　[GitHub Actions の実行履歴](https://docs.github.com/en/rest/actions/workflow-runs) ・ [配備物](https://docs.github.com/en/rest/actions/artifacts) ・ [コミットの比較](https://docs.github.com/en/rest/commits/commits) ・ [GitHub CLI](https://cli.github.com/manual/gh_api)
