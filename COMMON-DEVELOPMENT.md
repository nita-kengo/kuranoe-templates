# 共通仕様の更新を開発に引き継ぐ
開発開始時とリリース前に、このリポジトリの「次回更新で確認」Issueと共通配布元 nita-kengo/kuranoe-templates の shared-changes.json を確認する。関連する変更だけを実装・検証し、対応版または対象外の理由をIssueに記録して閉じる。個人のプロフィール本文や呼び名はIssueに転記しない。
新しいくらのえアプリや共通サービスでは、初回コミットに配布元の kuranoe-spec-check.yml を .github/workflows/kuranoe-spec-check.yml として組み込み、このルールを既存の AGENTS.md に追記する。既定ブランチが main/master 以外なら push の対象を合わせる。初回の実行とIssue作成を確認する。
共通仕様を変更する開発者は同じ変更で shared-changes.json に一意のID、変更点、適用条件、確認方法を追記する。既存IDを再利用しない。特定リポジトリに限定する場合だけ repositories 配列を指定する。

## ブランド表示と共通受信箱

ブランド表示はこのリポジトリの brand.json の ja と en を一緒に編集する。各リポジトリの brand-sync.yml は毎時、既定ブランチの登録済み表示を同期する。画面本文の対象追加は各リポジトリの brand-display-rules.json に、変更前後を一意に決められる表示句を登録する。新規アプリには同じワークフローを導入する。更新前の検証では apply-display-brand.py を作業コピーで2回実行し、2回目が変更ゼロになることを確認する。パッケージ名、署名、通信先、Driveの登録ID・旧名検索、指示ブロックの境界は表示名と独立して維持する。

Gatewayを組み込むAndroidアプリは、Gateway開発リポジトリの android/gateway-core をライブラリとしてビルドする。利用者が送受信を開いた時に本人のGoogleアカウントで接続し、追加のアプリ導入を要求しない。共通部品を変更したときは sync-gateway-core.py で組み込み先のソースをそろえ、各ビルドを確認する。
