# 共通仕様の更新を開発に引き継ぐ
開発開始時とリリース前に、このリポジトリの「次回更新で確認」Issueと共通配布元 nita-kengo/kuranoe-templates の shared-changes.json を確認する。関連する変更だけを実装・検証し、対応版または対象外の理由をIssueに記録して閉じる。個人のプロフィール本文や呼び名はIssueに転記しない。
新しいくらのえアプリや共通サービスでは、初回コミットに配布元の kuranoe-spec-check.yml を .github/workflows/kuranoe-spec-check.yml として組み込み、このルールを既存の AGENTS.md に追記する。既定ブランチが main/master 以外なら push の対象を合わせる。初回の実行とIssue作成を確認する。
共通仕様を変更する開発者は同じ変更で shared-changes.json に一意のID、変更点、適用条件、確認方法を追記する。既存IDを再利用しない。特定リポジトリに限定する場合だけ repositories 配列を指定する。
