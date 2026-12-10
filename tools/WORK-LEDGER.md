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

## 一覧の集計と再確認（DEV-047 便07）

全担当が Node.js 24 の同じ版の ledger-overview.mjs、direct-ledger.mjs、work-ledger.mjs、thread-inbox.mjs、ledger-delta.mjs を使う。合図は従来どおり。「次」の処理では担当の受信欄と残件を確認する。一覧の照会では受領、実行、進捗更新、集計の書戻しは一切しない。

1. 開始時に最新の非公開索引と組織図を取得し、最初のコマンドを実行する。出力の checked と開始時の索引をその照会中だけ手元に残す。初回は確定概要から全担当を判定する。
2. 回答直前に両方を再取得して二つ目を実行する。開始時からの変更案件と関係先、期限区分が変わった案件を再判定する。表示には必ず最新の出力を使う。組織図が変わったときは前回比較を省き新しい組で全担当を再判定する。入力を取得できない場合は未確認を明示し、古い結果を最新として使わない。
3. priority の理由・直通リンク、holds の案件・状態・原因・次担当・再開条件、counts の全担当を0件も含めて表示する。未受領便数、未受領案件数、状態未確認案件数を別の列にする。状態未確認は停滞や完了を意味しない。total は宛先別延べ数、実便数、実案件数。null のときは確定分 confirmed の範囲と未確認の理由を示す。リンクが null なら「リンク未確認」とする。
4. AIには原文・復元差分・識別値を含まない report 出力だけを渡し、追加判断は review・changedCases・warnings を中心に行う。優先度は助言であり、保留の解除や承認はできない。期限到来、24時間以内、緊急、要回答、進行中、同じ案件に関わる担当数を考慮する。期限は明記された YYYY-MM-DD または YYYY-MM-DD HH:mm（日本時間、日だけなら当日末）を使う。自由文や曖昧な期限は断定しない。
5. 版・取得情報が判明した担当は任意引数 live.json に部署名ごとの id・version・任意の sha256 を与える。取得失敗は null にする。更新中の関係先、版不一致は未確定。旧形式や不整合は最新の版を取り直し、必要な台帳だけ db に置いて再照合する。全件の再集計が必要な場合は、全版のメタデータと台帳をそろえて三つ目のコマンドを使う。案件・便・宛先別の受領と月別履歴を照合し、原本は変更しない。

```sh
node tools/ledger-overview.mjs start.json organization.md
node tools/ledger-overview.mjs latest.json organization.md start.json "$checked" db live.json
node tools/ledger-overview.mjs latest.json organization.md - - db live.json --rebuild
```

db と live.json は省略可。通常の finish は更新した部署だけ、未受領順に対応する要回答・緊急・期限情報を同じ確定保存に含める。導入時に限り開発統括が通常更新で全件の版とハッシュを確認し、全台帳を fetched、全担当分の取得結果を versions.json に用意して finish の末尾に --seed-overview を付けられる。変更部署は必ず保存後の実ファイルを使用する。全件監査と一致しない場合は追加集計を中止し、通常の予約照合に戻る。別部署の案件・受領欄は変更しない。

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

### DEV-049　取締役会による全スレの識別値検証

担当が分からなくなったら、本人に聞き直す前に必ず、最新の索引と組織図を取得して次を実行する。指定・名乗り・会話を優先する。

```sh
node tools/direct-ledger.mjs lookup Kuranoe-Work-Index.json Kuranoe-Organization-Tree.md
```

読取専用。unique-direct は現在の組織図と直接観測が一意に対応する強い根拠。unique-registry は登録上の一意な候補なので当該会話で裏付ける。id-unavailable は取得不能、not-observed は未登録、legacy-without-url は旧データ、registry-out-of-sync は組織図と索引の版を再確認する。ambiguous や obsolete-or-conflicting では自動採用しない。未解決なら理由を明示して本人に一度だけ尋ねる。IDは検証用で、単独での受領、権限付与、上書きを認めない。

新規・引継ぎ・交代後は初回通常更新（挨拶便等）、一斉調査は DEV-049/3 の受領更新で取締役会へ報告する。最新版を使い、確定後に urlIdPairs の当該 event と probe の survey を読み返す。schema 2 の initial は対象URL初観測、round は調査便の受領時。既に同じURLで着任済みでも更新ごとの組は残る。欠損は null とし、取得できた次の通常更新で補う。報告は非公開索引への自動記録で完了し、二重送信は不要。作業フォルダは scratch 直下の識別子に限定する。プロジェクトIDが確認できる場合は KURANOE_PROJECT_ID にその値を指定して stage を実行する。project は共通の対照値なので一対一の判定から除外。資格情報は一切対象に含めない。

最新版の direct-ledger.mjs で通常の台帳更新を行うと、予約時の担当・時刻・組織図版・登録URL・観測URL・取得区分と、スレッド、セッション、実行環境、作業フォルダ、プロジェクトの種類別SHA-256を一組で保存する。確定後の非公開索引 urlIdPairs が検証対象。再開時は予約時の組を維持する。受信側を代理観測しない。通常の照会、凍結中の担当は観測せず、検証のためだけに業務を発生させない。

- 自分がいま開いている会話のURLを画面等で直接確認できた場合だけ、stage の staging の後ろに追加引数としてそのURLを渡す（direct）。照合用の既存引数は変えない。組織図・引用・推測・別タブ・会話ID以外のIDから作ったURLを追加引数にしない。直接確認できないときは省略（registry）。登録URLとの矛盾時は保存を進めず本人に直ちに報告する。
- finish の DEV049 に異常があれば、確定後すぐ本人に担当・時刻・種類・対応の崩れ方を通知。取締役会にはDEV-049で連絡する。直接確認した2組の反例と登録URLを含む要確認を区別する。セッションや実行環境の変化だけでスレッドIDの反例にしない。生の識別値を保存・送信しない。担当や権限の判定に使わない。
- 読取専用の `node tools/direct-ledger.mjs probe index.json` で groups（初回・直近・一致・変化）、moves（同一担当のURL変更とスレッド値変化）、alerts（双方向の不一致）、unobserved を確認。event で元の組を照合する。新旧スレの直接観測を移行記録と突き合わせ、日跨ぎや環境変更を別に確認する。同一応答内の複数操作は独立した再訪の証拠にしない。URLを持たない旧 observations の後付け補完は禁止。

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

## 一括受領と差分の利用（DEV-048便06）

通常は全担当でこの方式を使う。単独の受領と既存の履歴も引き続き使える。照会時に受領や台帳更新を行わない。受領は担当の「次」等の処理指示がある場合に限る。

1. 最新の索引と対象台帳の実ファイルID・版を取得する。同じコミットの ledger-delta.mjs も用意する。手元に前回の台帳があれば下記のコマンドを使う。キャッシュなし、差分の欠落・不一致、旧形式の差分は full となる。初回と full では対象台帳を再取得し、実ファイルID、版、全体のSHA-256、所有者、原文を照合する。版や内容が索引と異なる場合は再取得し、解消しなければ保留。復旧時は全担当を audit で照合する。
2. hit は変更なし、delta は索引内の変更ページから復元済み。新規の作業用パスに出力し、従来と同じ read で照合する。更新予約中の対象は保留。差分は最大64 KiBの範囲で直近分を保存し、保存後の再取得確認には必ず実ファイルを使う。
3. 登録順の先頭から処理可能な分を選ぶ。各便を read(key) で確認し、一件ごとの要約と原文の digest を付ける。action は receiveMany、data は {"items":[{"key":"DEV-123/1","digest":"原文のSHA-256","summary":"確認した要旨"}]}。空、欠番、重複、順序違い、原文不一致は一括して中止。月別履歴は便ごとに残す。
4. 上記の stage → 予約 → 自部署の保存 → finish → 確定を一度だけ行う。各保存後の読戻しは省略しない。途中で止まったら同じ予約を照合し、不足分だけを再開する。既に確定した場合は履歴と原文を照合し、再受領しない。

```sh
node tools/ledger-delta.mjs index.json "$owner" "$url" "$previous" "$file_id" "$version" "$new_path"
```
