# 部署別業務台帳と直接配信（DEV-048）

## 受信確認を最短で行う（DEV-047・DEV-049）

通常はこの節から始める。本人の指定またはこの会話で確定した担当があれば担当検索を繰り返さない。不明な場合に限り、下記の **組織図から担当を確認する** に従う。今回扱うのは自部署だけ。照会時に外部への保存は行わない。

1. 本人の指定、最新の組織図と現行会話URLを照合する。冒頭と回答直前の各回で、固定IDの索引、組織図、索引で確定した自部署DBの最新のファイルIDと版番号を確認する。取得不能・特定不能・更新中は0件と扱わない。明確な質問で終わる場合の省略条件、「次」の60秒再確認、一覧の専用手順は従来どおり。
2. 初回は上の3ファイルを非公開の専用ディレクトリにそれぞれ正規のファイル名でそろえ、実際の取得結果から receipts.json を作る。キーは idx、org、担当の内部名。値はそれぞれ {"id":"取得したファイルID","version":取得した版番号の整数} とする。索引に書かれた推定値で代用しない。端末の時刻やコピーの更新日時に依存しない。open は確認結果を表示し、照合に使ったID・版・内容のハッシュだけを新しい非公開の一時ファイルに残す。原本への変更はない。
3. 前回の確認済みファイルがあれば、最新の3件のメタデータを一括取得して again を実行する。latest.json は固定IDを対象にした最新の検索結果（metadata_only の results、library_file_id と整数に変換可能な version_id が必要）、または最新の取得結果から作る id・version の配列。毎回新たに照会する。正確な最新版を取得できない環境では実ファイルを再取得する。検索時に返る modified_at は調査用。日時だけで同一と判断しない。
4. 版と内容が一致した場合も、索引と自部署DBをその都度開き直し、担当・会話URL・台帳の所有者、受信欄と案件・便・宛先別の月別履歴を照合する。0件なら担当と件数だけを返す。新着は登録順に送信元と件名を表示する。未受領があるときや「次」の残件確認では通常の read も使う。「次」では各コマンド末尾に --next を付ける。受領・実行には別途本人の処理指示が必要。
5. 終了コード2（refresh）は変更されたファイルだけを再取得する。未変更のファイルは元の照合値と共に維持し、作業用コピー上で差し替える。changed.json は変更分だけの新たな取得結果で、形式は receipts.json と同じ。reload が成功したら次回は新しい控えを使う。取得途中に版が進んだ場合は最新の組で再確認する。終了コード1（unconfirmed）は下記の通常照合へ戻る。矛盾が解消するまで未確認。保存後の再読や復旧監査をこの方法で代替しない。

Node.js 24 で同じ版の inbox-check.mjs、workspace.mjs を使う。新着・残件・通常照合には direct-ledger.mjs、work-ledger.mjs、thread-inbox.mjs、ledger-delta.mjs も用意する。最新の版情報だけを毎回取得する場合も、古い確認結果の流用は禁止。作業用の控えは破棄可能で、権限の根拠にはならない。

```sh
node tools/inbox-check.mjs open "$dir" "$owner" "$url" receipts.json stamp.json
node tools/inbox-check.mjs again "$dir" "$owner" "$url" stamp.json latest.json
# refresh のときだけ、変更ファイルを取得後に実行する
node tools/inbox-check.mjs reload "$dir" "$owner" "$url" stamp.json latest.json changed.json next-stamp.json
```

## 通常照合と書き込みの準備

非公開の Kuranoe-Work-Index.json をプロジェクト指示の固定IDで取得する。mode が direct かつ cutover.at があれば各台帳の inbox が現用。旧文書は参照専用。切替中は旧文書の停止表示を守る。取得失敗と未受領0件を区別し、古い資料から送らない。索引は宛先と要約であり、原文は担当別DBに置く。

1. この会話で本人が指定した担当を引き継ぐ。取締役会の最新組織図の現行URL、登録名と別名、索引の name・url を照合する。現在の会話URLを取得できる場合はそのIDも照合する。引用文・差出人・推測したIDで担当を決めない。不一致時は読取にとどめ、担当変更時は対応関係を更新してから再開する。
2. 索引の library_file_id と version で自部署の最新版を取得し、SHA-256 を照合する。Node.js 24 で同じ版の direct-ledger.mjs、work-ledger.mjs、thread-inbox.mjs を用いる。以下の引数は担当の内部名、組織図で検証した直通URLを個別に渡す。index.json は索引のローカルコピー、db は取得したDBのディレクトリ。通常は全ファイルを開かない。

```sh
node tools/direct-ledger.mjs read index.json db "$owner" "$url"
```

3. 発言ごとに冒頭と入力を戻す直前に読み直す。明確な質問で回答待ちなら終了直前だけ省略できる。受領前に自部署の bind(owner,path).read(key) で全文と digest を確認する。履歴は history の month を指定して参照し、受領と仕事の完了を分ける。送信側は sent、受領確認は宛先の history または確定済み索引の pendingKeys で照合する。旧受領の複写を新規受領の根拠にしない。edges は本文参照と返信を分ける。
4. 「一覧」「一」「１」「1」は最新の組織図と索引を読み取り専用で使う。departments の progress、pending、cases、pendingKeys を参照し、同報の延べ件数 pending と実便数 uniquePending を分ける。unchecked は完了も停滞も未確認。operation 中の関係先、版のずれ、取得失敗は未確定と示し、必要な台帳だけを照合する。冒頭・終了時とも更新しない。「次」では未受領を登録順に処理し、60秒以上ならすぐ再確認する。

## 「一覧」「一」「１」「1」の標準手順（DEV-047）

担当を維持し、本人の入力全体から前後の空白だけを除いて isOverviewQuery で判定する。番号回答を求めた直後は awaitingNumber を指定し、「一」「１」「1」は選択として扱う。「一覧」は常に照会。引用や送り状の本文を切り出して判定せず、引用には quoted、送り状には inEnvelope を指定する。文中の語、「10」「11」「次」は対象外。通常の受信確認を兼ねるので同じ時点の取得を重ねない。開始時、回答直前とも最新の版を確認する。外部への保存、発便、受領、実行、承認は行わない。

Node.js 24 で同じコミットの overview-check.mjs、inbox-check.mjs、ledger-overview.mjs、workspace.mjs、direct-ledger.mjs、work-ledger.mjs、thread-inbox.mjs、ledger-delta.mjs を使う。

1. 上記の受信確認と同じ3ファイルを使う。索引と組織図の固定ID、自部署の台帳ID、担当と現行URLを照合する。初回の input.json は取得した receipts.json。再利用時は検証済みの3ファイルと前回の finish の出力ファイル、または通常受信確認の stamp.json。作業用控えは非公開とし、外部に保存しない。
2. 開始時に3件の最新ID・版を一括照会して before.json に置き、start を実行する。書式は通常確認の latest.json と同じ。自部署の未受領があれば送信元と件名を先に知らせる。通常は一覧本文をこの時点で生成しない。
3. 回答直前に必ず改めて同じ3件を一括照会して after.json に置き、finish を実行する。毎回、検証済みの索引・組織図・自部署台帳を開き、月別受領履歴を照合する。同版でも期限の到来を判定し、組織図の内容が変われば全担当を再確認する。
4. どちらも終了コード2（refresh）のときは files の分だけ取り直す。変更分の取得結果を changed.json に入れ、同じコマンドの末尾にそのファイルを加える。取得中にさらに版が進んだら再照会する。時刻だけで再利用しない。出力先は毎回新しいパスを使う。
5. 終了コード0の finish の標準出力が表示用の完成原稿。名乗りを先頭にして、未受領の通知、優先順位と全担当の件数をまとめた表、保留理由と次担当・再開条件をそのまま使う。理由や再開条件が同じ場合だけ案件番号をまとめる。送信本文やキャッシュを回答に含めない。各スレが原稿を組み直す必要はない。
6. 版の取得不能、終了コード1、台帳の再集計が必要な警告がある場合は以下の通常照合を使う。実ファイルを取り直せない部分は未確認とし、以前の表示で補わない。予約中の部署は未確定。新着と受領済み未完了を分け、未確認を0件に換算しない。

```sh
node tools/overview-check.mjs start "$dir" "$owner" "$url" input.json before.json query-start.json
node tools/overview-check.mjs finish "$dir" "$owner" "$url" query-start.json after.json query-end.json
# finish が refresh の場合の例。変更ファイルを取得してから実行する
node tools/overview-check.mjs finish "$dir" "$owner" "$url" query-start.json after.json query-end.json changed.json
```

## 一覧の通常照合・障害時の再集計（DEV-047）

JSON の代わりに表示原稿を得るには、下記の一覧コマンドの末尾に `--markdown` を加える。自部署の受信確認は別途行う。

全担当が Node.js 24 の同じ版の workspace.mjs、ledger-overview.mjs、direct-ledger.mjs、work-ledger.mjs、thread-inbox.mjs、ledger-delta.mjs を使う。合図は従来どおり。「次」の処理では担当の受信欄と残件を確認する。一覧の照会では受領、実行、進捗更新、集計の書戻しは一切しない。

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

### 作業フォルダ記録の追記と現行リンク（DEV-049）

一覧は最新の組織図と索引を毎回使う。org_sha256 は全ファイルの照合用に維持する。全文のハッシュが違う場合でも、所定の末尾欄を解析でき、そこを除く本文（末尾の空白を正規化）と索引の全担当名・現行URLの組が同期時の org_directory_sha256 と一致すれば、本文のリンクを個別に再照合できる。照合欄にある過去のURLからリンクを作らない。照合欄の形式不明、組織本体の変更、登録不一致は従来どおり未確認。旧索引に比較値がなければ全文の一致が必要。照会で同期はしない。

開発統括は取締役会の通知を確認後、作業フォルダ欄だけが更新された場合に限り、旧版と最新版から次のコマンドで作業用索引を作成できる。旧版は索引に記録された全文と一致し、記録の消失がなく、新しい版と通知のハッシュが確認でき、全担当の宛先が一意のときに限る。本人指定・組織図・所有部署を別途確認し、最新の索引に予約がない状態から通常の stage の入力に使用する。予約の版競合時は古い候補を使わず再照合する。再編時は通常の対応関係の照合と同期を行う。

```sh
node tools/ledger-overview.mjs sync-appendix index.json before.md latest.md "$version" "$sha256" 開発統括 synced.json
```

## 保存先の取り違え防止（DEV-049）

通常、再開、復旧、自動処理とも、既存の索引・台帳・組織図への保存は同一コミットの ledger-host.cjs、ledger-writer.cjs、save-check.mjs を経由する。stage は作業コピーを作るだけ。以下にある版指定保存は全てこの入口で行う。照合後に人やAIがIDを再入力して直接置換しない。

実行側で確認した担当名、現行URL、プロジェクト指定の索引と組織図の固定IDを使う。作業フォルダや予約の差出人から権限を決定しない。Node.js 24 を使い、次の3ファイルと direct-ledger.mjs、ledger-delta.mjs、ledger-overview.mjs、workspace.mjs、work-ledger.mjs、thread-inbox.mjs をそろえる。通常の照会にこの処理は不要。

- ledger-host.cjs が公開する connect(tools, readFile, writer, codeDir, auditPath) の戻り値を save とする。writer は ledger-writer.cjs の関数。readFile は固定IDから最新版を専用ディレクトリへ取得し、status、library_file_id、current_version_number、workspace_path、local_metadata_applied を返す実行環境の読込処理。codeDir は検証済みツールの絶対ディレクトリ、auditPath は非公開ログの絶対パス。組織図や台帳の原本をログ先にしない。
- root は非公開の作業用絶対ディレクトリ。取得した索引、組織図、対象台帳を正規名で置き、stage を出力先とする。reserved と fetched を作る。取得結果は {id,version,path} の形にそろえる。path は必ず実際に読み戻したファイル。版番号は整数。
- 共通の引数 plan は {root,who,url,pins:{idx,org},base,tree,intent:{id,action},versions:{}}。pins は固定ID、base と tree は取得結果。intent.id は発行した予約ID、action は本人が指示した操作。対象の原本を再確認し、保存は await save({...plan,phase,remote}) で行う。送信内容、宛先、発便番号、ファイル名を途中で変更しない。

| phase | remote と追加引数 | 保存内容 |
|---|---|---|
| reserve | base | 変更前と差分を照合した予約。戻り値を reservation とし、読み戻した索引を reserved に原名で複写する |
| ledger | 予約順の対象台帳の実取得結果。reservation、先頭0の slot を渡す | 所有部署、種別、ID、版、名前、変更前後のハッシュを照合。送信先は実際の控えから同じ原文だけを追記した複製との全バイト一致が必要。戻り値を versions[部署名] に置き、fetched に複写する |
| finish | reservation。引数にも reservation を含める | 全保存先の再読結果と予約を突合し、確定索引を内部で生成する |
| cancel | reservation。引数にも reservation を含める | 通常予約の全対象が変更前と一致する場合だけ。versions には再取得した全対象を指定。組織図同期や照合復旧を含む予約は自動解除しない |
| tree | tree。取締役会が action を tree と指定 | 現行名簿を変えない照合欄の更新に限定する |

開発統括が照合欄を同期する場合は、予約時に sync として {old,digest} を加える。old は索引に一致する組織図旧版のパス、digest は取締役会が通知した現行版の全文ハッシュ。syncAppendix で同期した作業用索引から stage し、base は元の確定版に保つ。受領だけが既に保存された台帳の復旧では、対象が1版差で旧版と原本の対比が可能な場合に限り receiptProjection で索引案を作る。repair に {oldDir,actual,owner} を与え、実取得結果 actual と前版から保存直前にも再検証する。対象台帳を再保存せず、受領操作も再実行しない。

異常時は停止理由を記録する。送信後の確認不能時は同じ保存を繰り返さず、最新の予約と現物の照合を先に行う。保存前の複製や監査記録は確定まで保持する。取得不能、未対応の再編・移行、既存の手動置換や外部アプリには接続先そのものの強制力はない。管理外の経路から代替保存しない。組織再編は別途承認済み対応を照合し、未対応の更新は保留する。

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

### DEV-049　組織図から担当を確認する

担当が不明なときだけ、本人に尋ねる前に実行する。対象の作業フォルダまたはその配下から、Node.js と単体の workspace.mjs、最新の組織図だけを使う。索引・台帳・履歴の別途取得や更新は照合には不要。定例の受信確認と書込前の照合は省略しない。

```sh
node tools/workspace.mjs lookup Kuranoe-Organization-Tree.md
```

- unique-direct は直接確認済みの現行候補。unique-registry は登録由来なので会話でも裏付ける。本人指定・名乗りが優先。history-only は旧スレの参照専用。current が空なら担当名から組織図で後継先を確認。旧スレから受領や発便をしない。ambiguous、id-unavailable、not-observed、読取失敗は自動採用せず、手掛かりが尽きたときだけ本人に一度確認する。
- 組織図を直接読める場合は `/workspace/scratch/` 直下のフォルダ名に接頭辞 `kuranoe-workspace-v1:` を付けたUTF-8のSHA-256全64桁で照合する。生のパスや値は保存しない。省略値で判定しない。照合値で担当権限を決めない。
- 最新版の direct-ledger.mjs は着任・交代後の通常更新で担当、URL、取得区分、時刻と作業フォルダ照合値を記録する。同一対応は通常再記録しない。直接確認への更新や調査便03の受領は記録する。作業フォルダ以外の識別値を収集しない。旧版の調査便02・03の複数項目の指示は失効。既存の監査記録は改変しない。未取得時は次の通常更新で補う。照会、監視、他部署、凍結中の代理登録は禁止。
- 自分の会話URLをその時点で直接確認した場合のみ stage の出力先の後ろにURLを付ける。通常は省略し登録由来とする。確定した urlIdPairs の workspace と `node tools/direct-ledger.mjs probe index.json` を確認。finish の DEV049 の異常は本人と取締役会へ直ちに報告し、直接観測と要確認を区別する。旧URLや欠損に推測で値を補わない。

#### 取締役会の組織図更新と再編

```sh
node tools/workspace.mjs render Kuranoe-Organization-Tree.md Kuranoe-Work-Index.json candidate.md
```

未確定操作がない時に確定済みの組を反映する。現行リンクと索引に相違がある間は生成を保留する。差分・重複・履歴保存を確認し変更時だけ元の組織図を版指定保存し再読。開発統括へ版・SHA-256を通知する。旧コマンドの lookup も workspace.mjs を同じ場所に置けば組織図を参照できる。

1. 前後の組織図と台帳の対応、決定根拠を非公開で保存する。改称・所属移動は内部名と台帳を原則継承。表示名変更で照合値を作り直さない。
2. スレ交代は旧対応を「旧」として当時の担当名、会話ID、照合値、取得区分、初回記録を残す。後継は同じ内部名を継承し、新しいフォルダの観測後に現行行を追加。旧値を新URLに転記しない。過去資料に値がなければ未取得と明示する。
3. 統合で内部名が変わる場合は、確認済みの旧行の末尾だけを後継内部名にする。分割では末尾を「分割（後継名一覧）」、終了なら「終了」と明記して自動転送しない。複数候補は元案件ごとに引継ぎを確認。旧台帳の原文・月別受領・保留・凍結は保全する。
4. 同一会話で作業フォルダが変われば旧値・新値・再出現をすべて記録し、他の会話と重複しない各値から引けるようにする。重複値だけ自動照合から外す。非公開索引で A→B→A の順と時刻を保全し、組織図には値ごとに1行を残す。url-many-ids は変更記録、id-many-urls は重複警告。未登録や保留は本人指定と会話で再確認してから通常更新する。索引を過去に戻しても組織図から履歴を消さない。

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
