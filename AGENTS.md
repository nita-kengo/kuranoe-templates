## 共通仕様の更新確認
開発開始時とリリース前に「次回更新で確認」Issueを確認し、対応版または対象外の理由を記録して閉じる。配布元 nita-kengo/kuranoe-templates の COMMON-DEVELOPMENT.md と shared-changes.json を参照する。新規アプリでは配布元の install-review.py を使って初回コミットにこの手順と通知ワークフローを含める。

## 台帳の更新
台帳の共通コード、運用手順、検査の変更は tools/WORK-LEDGER.md「互換性の自動検査と本番反映」に従い、dev048-ledger-compat で検証し ledger-release.cjs の promote を使う。設定と全環境の合格前に main を直接進めない。
