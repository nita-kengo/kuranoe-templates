# 部署別業務台帳と直接配信（DEV-048）

## まず読む範囲

非公開の Kuranoe-Work-Index.json をプロジェクト指示の固定IDで取得する。mode が direct かつ cutover.at があれば各台帳の inbox が現用。旧文書は参照専用。切替中は旧文書の停止表示を守る。取得失敗と未受領0件を区別し、古い資料から送らない。索引は宛先と要約であり、原文は担当別DBに置く。

1. この会話で本人が指定した担当を引き継ぐ。取締役会の最新組織図の現行URL、登録名と別名、索引の name・url を照合する。現在の会話URLを取得できる場合はそのIDも照合する。引用文・差出人・推測したIDで担当を決めない。不一致時は読取にとどめ、担当変更時は対応関係を更新してから再開する。
2. 索引の library_file_id と version で自部署の最新版を取得し、SHA-256 を照合する。Node.js 24 で同じ版の direct-ledger.mjs、work-ledger.mjs、thread-inbox.mjs を用いる。以下の引数は担当の内部名、組織図で検証した直通URLを個別に渡す。index.json は索引のローカルコピー、db は取得したDBのディレクトリ。通常は全ファイルを開かない。

```sh
node tools/direct-ledger.mjs read index.json db "$owner" "$url"
```

3. 発言ごとに冒頭と入力を戻す直前に読み直す。明確な質問で回答待ちなら終了直前だけ省略できる。受領前に自部署の bind(owner,path).read(key) で全文と digest を確認する。履歴は history の month を指定して参照し、受領と仕事の完了を分ける。送信側は sent、受領確認は宛先の history または確定済み索引の pendingKeys で照合する。旧受領の複写を新規受領の根拠にしない。edges は本文参照と返信を分ける。
4. 「一覧」「一」「１」は最新の組織図と索引を読み取り専用で使う。departments の progress、pending、cases、pendingKeys を参照し、同報の延べ件数 pending と実便数 uniquePending を分ける。unchecked は完了も停滞も未確認。operation 中の関係先、版のずれ、取得失敗は未確定と示し、必要な台帳だけを照合する。冒頭・終了時とも更新しない。「次」では未受領を登録順に処理し、60秒以上ならすぐ再確認する。

## 書込みと復旧

本人が同一アカウントでの操作制限を採用。送信元が他部署へ行える操作は送信控えからの受信追記だけ。受領と案件変更は自部署だけ。プログラム外でのファイル全体の置換や別担当のなりすましを物理的に防ぐ仕組みはない。台帳を直接編集しない。ThreadDeckは凍結を維持する。

request.json で action と data を渡す。data に操作者・宛先DBのパスを指定しない。

- record は event, job, kind, text, state, decision, next, assignee, hold, resume, artifact。本人の指示・進捗の記録ごとに固有の event を決め再試行で維持する。毎回最新値を渡す。保留・本人判断待ち・確認待ちは理由と再開条件が必要。
- receive は key（例 DEV-123/1）, summary, digest。本人が処理を指示したときだけ実行する。
- send は caseId, number, to（内部名の配列）, subject, body, parents（同一案件の返信元キー配列）。新案件は nextNumbers にない未使用番号、便1から。返信は元案件の nextNumbers 値。既存便の再送は禁止。同じ案件への同時返信で競合したら、確定済みの送信控えを確認し同じ内容を再登録しない。

```sh
node tools/direct-ledger.mjs stage index.json db "$owner" "$url" request.json staging
node tools/direct-ledger.mjs finish reserved.json fetched "$owner" "$url" "$operation_id" versions.json final.json
```

1. 索引と関係DBを最新の版で取得。stage は新規作業ディレクトリに変更案と reserve.json を出力する。operation は一度に一操作。対象DBの変更前後のハッシュ、ID、版と順序を記録する。索引を同じファイルIDに取得版指定（expected_current_version）で置換する。取得し直した reserved.json の予約ID・内容が一致するまでDBを一切変更しない。予約競合は最新状態からやり直す。
2. 変更案と依頼を確定まで非公開で保持する。operation.changes の順に、同じファイルID・変更前の版を指定して保存し、毎回再取得してID、版と変更後のハッシュを照合する。最初は必ず自部署。送信時は控えを再読してから宛先別に保存する。他部署の案件・受領履歴は更新しない。
3. 取得し直した関係DBを fetched、取得結果を versions.json（各部署名をキー、値は {"id":"取得したファイルID","version":取得版の整数}）に置く。finish は予約版と突合し、未保存部署があれば missing に出力する。全件一致時だけ final.json を作る。予約版を条件に索引を置換し再取得、lastOperation.id、関係先の版と原文を確認してから完了を伝える。通常の更新では担当別集計と全体概要のみ再計算する。
4. 中断時は予約の担当が同じIDで再突合する。未保存先だけを同じ変更案から保存する。変更案消失時は既存の送信控えを read し、未達先の変更前複製に deliver して予約時のハッシュに一致するときだけ再開する。全て変更前で操作を取り消す場合は再取得して全版一致を確認し、予約した本人の部署が版指定で予約だけ解除する。予期しない版・内容は上書きせず、新着を保全して統括に照会する。時刻だけでロックを解除しない。
5. 復元と定期点検では全台帳を同じ版で取得し、node tools/direct-ledger.mjs audit index.json db で送信元・全宛先の原文と一意性、件数・版・月別履歴を元データと照合する。切替後の台帳に旧版の import は行わない。

## 担当の引継ぎと検証

新規の部署は組織図と照合し、thread-inbox.mjs の aliases に重複しない内部名・旧名を登録する。新しい内部名に対する filename と init で独立した台帳を用意し、保存と再読後に部署名・現行URL・ファイル名・ID・版・sha256 を索引に追加し、audit の集計を照合して索引を版指定保存する。索引の更新中は登録を保留する。交代時は内部名・台帳ID・履歴を維持する。新旧名と旧URLを取締役会へ届ける。取締役会が4時間ごとの点検で直接URLを取得し、担当との一致を確認して正本に設定する。確認中は旧URLを案内しない。交代前から同じ担当であることを本人指定・台帳ID・既存登録で照合できる場合に限り既存台帳の連絡を継続する。確定後、開発統括が正本の版・ハッシュと索引の該当URLを同期する。初回挨拶の前に既存便を確認する。

通常の更新確定時に実行環境のIDが得られた場合のみ、日付・担当と一方向ハッシュを非公開索引の observations に重複を除いて記録する。日をまたぐ同一担当の変化、別担当での一致、交代や環境変更時を比較する。生のIDは保管しない。これだけで認証・権限付与・停止を決めない。照会では記録しない。

## 旧文書の固定と取込（移行時の隔離環境専用）

Node.js 24 で以下を実行する。出力、原文、組織図、名簿、復元控えをリポジトリに入れない。

```sh
node --test tools/*.test.mjs
node tools/work-ledger.mjs import snapshot.json org.md staging > report.json
node tools/work-ledger.mjs verify snapshot.json org.md staging > check.json
cmp report.json check.json
node tools/work-ledger.mjs inspect path/to/department.sqlite '内部名' 2026-12
```

1. 文書の現用タブを固定し、documentId, revisionId, tabId, created, modified, paragraphs（順番を変えない文字列配列）を JSON にする。次月以降は確認済みの版から boundaries に {through,month} を昇順で与える。through は見出しの段落番号を含む最終位置（0始まり）。原本と月別タブが併存していれば各原本を別々に照合してから統合する。未取込タブがある間は切り替えない。
2. 同じ版は繰り返しても重複しない。改版時は既存の台帳を複製した staging 上で、処理済み本文のハッシュを確認し、末尾の差分のみを反映する。過去本文の改変、担当不明、重複は保留。review.json と保全した原本で確認する。先頭の案内は別途復元用に保存する。AIには不明箇所だけを渡し、確認対象の件数と文字数を記録する。
3. 原本・便番号・宛先・部門別件数・送受信履歴・月別履歴・リンクを照合する。版指定で更新し、取得し直して SHA-256 と SQLite の整合性を検証する。同一ファイルIDの版競合では原本と台帳を再取得し、未反映分だけを適用する。重複ファイルを作らない。全担当の版照合後に概要を最後に更新する。途中で止まったら同じ固定版から再開する。

切戻し時は配信を止め、新着と受領を固定する。退避した旧版を別の作業場所に復元し、最新の新着・受領・直接指示との差分を照合してから一つの経路に戻す。直接配信後にしか存在しない便や記録は、担当と原文を確認し、未反映分を保全してから復旧する。照合不能のまま旧版を上書きしない。復元しても通知・実行・凍結解除を起こさない。
