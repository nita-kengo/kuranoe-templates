## 共通仕様の更新確認

登録済みの現任担当は毎発言、業務・回答に先立ち tools/PROJECT-RULES.md の R01 に従い、最新確定版の work-start.cjs で start.begin を実行する。新規相談には部署処理を行わない。

開発開始時とリリース前に「次回更新で確認」Issueを確認し、対応版または対象外の理由を記録して閉じる。配布元 nita-kengo/kuranoe-templates の COMMON-DEVELOPMENT.md と shared-changes.json を参照する。新規アプリでは配布元の install-review.py を使って初回コミットにこの手順と通知ワークフローを含める。

## 台帳の更新

各実行環境の起動時に tools/WORK-LEDGER.md「起動時のプログラム同期と再利用」に従って確定 main の共通実行ファイルを準備する。同じ版の検証済みファイルを呼び出し、変更・欠損分を補う。既存のプログラム本体を毎回生成し直さない。担当情報、権限、秘密情報、送受領の記録を他の環境に移さない。

台帳の共通コード、運用手順、検査の変更は tools/WORK-LEDGER.md「互換性の自動検査と本番反映」に従い、dev048-ledger-compat で検証し ledger-release.cjs の promote を使う。設定と全環境の合格前に main を直接進めない。

## スレ交代手順を改訂するとき

手順変更を担当した作業で、tools/PROJECT-RULES.md の該当規則、tools/WORK-LEDGER.md、開始・共通・復元手順と実装を突き合わせる。変更が必要なプログラムと正常系・拒否系の試験を同じ変更で修正する。tools/handover-check.mjs の対象に新しい参照節も加える。node tools/handover-check.mjs --reviewed で定型文と照合値を同期し、差分、受信側の判定、全互換試験を確認する。照合値だけの差し替えは禁止。反映は上記の台帳の更新手順に従う。
