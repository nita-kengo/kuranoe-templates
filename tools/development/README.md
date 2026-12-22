# 開発中の照合と試験を繰り返すとき

確定mainの同じ版を取得し、リポジトリ直下で実行する。入力は権限のある資料の非公開コピーに限る。ビルドのためのソース保存とAPK手渡し以外は照合や模擬試験の事実だけを記録する。既存の署名検査、復旧元の確認、実機試験、配布承認、本人判断や凍結の条件は変わらない。APK手渡しは許可された本人のライブラリに検証済みの新規APKを保存する。ソース保存は指定した担当リポジトリの許可済みブランチを更新する。どちらも更新配信やチャット送信は行わない。結果を使う前に版とハッシュを照合する。

## APKの記録を照合する

Python 3.10以上の標準ライブラリで動作する。次の変数には各ファイルのパスを指定する。出力先は毎回新しくする。

```sh
python3 -I -B tools/development/apk_compare.py --registry "$registry" --base "$base" \
  --melody "$melody" --walk "$walk" --item "$item" --out "$out"
```

- registry は復旧横断表CSV。任意の base は元のAPK一覧CSVで、指定時は7項目を全行比較する。
- melody は MelodyVault の監査CSV、walk は WalkHeading の照合記録Markdown、item は ItemFinder の版別監査テキスト。1つ以上を指定する。12月15日に用いた書式に対応する。対象アプリごとに横断表の全対象行が必要。異なる書式を推測で読み替えない。
- comparison.csv は全照合行、candidates.csv はソース欄の差の確認用。summary.json が最後まで生成されたことと終了コード0を確認する。保存名とAPK全体のSHA-256で行を突き合わせる。アプリIDと内部番号だけでは識別しない。同一実体の別名、個別資料の記載、横断表のソース、保管先コミットを別に残す。差や候補を作成元確定として転記しない。双方未確定の行は全照合行で確認する。APK本体の再検査は含まない。

## Actionsの結果を取得する

通常の進捗確認は [共通入口の一括確認](../WORK-LEDGER.md#ビルド結果の一括確認) に対象実行をまとめて渡す。ジョブごとの定期確認や正常ログの展開は省く。成果物が必要なら最初から次のように正確な保存名を指定する。ビルド成功後の実行一覧・ジョブ一覧の再取得は不要。実行番号が既知なら単一実行の k.ci にも同じ指定ができる。

```js
const result = await k.build({repo,head,event,workflow},{artifactName})
```

成功時の results[0].artifact はIDとバイト数。該当なし、複数一致、版の不一致、期限切れ、情報不足は unconfirmed。実行とコミットにひも付いた記録の確認までで、再実行の何回目に作成されたかやファイル内容までは保証しない。取得時の照合と署名・配布の確認は維持する。障害の診断・実ファイルの取得には以下を使う。

認可されたGitHub接続で使う。git は操作名と引数から構造化応答を返す既存の読取関数。版固定した actions.cjs の inspect を呼ぶ。数値IDと40桁の head は対象の実行記録で確認する。

```js
const {inspect} = require('./tools/development/actions.cjs')
const request = {repo, head, event, workflow, run}
const result = await inspect(git, request)
if (result.status === 'checked') {
  // 一覧だけならここで終了。指定のZIPを取得する場合だけ次を呼ぶ。
  const received = await inspect(git, {...request, artifact: {id, name}}, receivePrivately)
}
```

**一覧照会**で実行・ジョブ・成果物の一覧を確認できた場合は `checked` を返す。期限切れ・期限不明の成果物も一覧に含む。各成果物の `expired` は確認時点で期限内なら `false`、期限切れなら `true`、不明なら `null`。期限内でも取得成功は保証されない。先頭ページが上限に達した場合、実行やジョブが成功していない場合、一覧の欠落や照会失敗は `unconfirmed` とし、確認済みの0件と区別する。

**指定取得**では対象のID・名前・期限を含めて取得前後に再照合する。対象が期限切れ・期限不明なら `unconfirmed` で停止し、受取関数に参照を渡さない。別の成果物の期限では判断しない。受取関数は非公開のファイル参照とメタデータを受け取り、失敗時は false を返すか例外を送出する。`reference-received` は参照の受け渡しまでを示す。データとダイジェストの照合、ZIPの内容確認、APKの既存検査は利用先で別途実施する。一覧の名前は個別の .name から参照できるが、公開表示や保存に含めない。ジョブ成功から単体試験の実施は推定しない。

## 確認済みのNode模擬試験を準備する

Node.js 22.12以上を使う。次は ItemFinder の例。既存の画面・音声・カメラの模擬と、テスト固有の判定をそのまま使う。

```sh
python3 -I -B tools/development/mock_env.py --root "$src" \
  --input public/app.js --input public/reference.js \
  tests/continuous-search.cjs tests/registration.cjs tests/reference-view.cjs
```

通信せず、個人情報や秘密を使わないことを確認したものだけを渡す。ネットワークを遮断する機能はない。指定したJSだけを一時領域に複製・再読し、入力と試験順の指紋を記録する。各試験を独立したNodeプロセスで毎回実行する。親の環境を引き継がず、標準入力とログを渡さない。終了値・時間切れを確認し、失敗時は既存の手順で調べる。

## 観測結果を記録する

```sh
python3 -I -B tools/development/record.py --apk "$out/summary.json" \
  --mock "$mock_json" --actions "$results_json" --out "$new_record"
```

入力は1種から指定できる。mock は上記の標準出力JSON、actions は inspect の戻り値を並べたJSON配列。元の記録は保持する。新規ファイルに入力ごとのハッシュ、観測値と記録時刻を保存して再読する。保存成功だけで試験合格にはしない。未確認・失敗・時間切れは各欄で確認する。実行環境の違い、未取得、再検査の要否は担当者が判断する。

Actions の保存結果は `checks.actions.observed` で確認する。`checked` と `reference-received` の各実行に、一覧の総数 `artifacts` と内訳 `artifact_expiry` を残す。内訳の `unexpired`（期限内）、`expired`（期限切れ）、`unknown`（期限不明）の合計が総数になる。期限欄の欠落は不明に含める。保存時に期限を再計算しない。確認済みの空一覧は3区分とも0。`unconfirmed` に件数は付けない。旧記録で内訳がない場合、当時の区分はその記録からは判断できない。

共通試験は `node --test tools/development.test.mjs` で実行できる。架空の入力だけを使い、実際のGitHubや台帳には接続しない。

## 試験結果を一度記録し、三つの報告案を作る

担当者が確認した5項目を非公開のJSONにまとめる。実測値は項目名に単位を添え、数値で記す。根拠は照合できる記録番号などの短い識別子に限り、個人情報、秘密値、ログ原文やURLは含めない。

```json
{"対象版":"模擬アプリ 1.2.3 (4)","実測値":{"失敗件数":0,"所要時間（秒）":1.25},"成否":"成功","未確認事項":["実機での再起動"],"根拠":["試験記録-17","試験記録-18"]}
```

```sh
python3 -I -B tools/development/record.py --report "$facts" --out "$new_record"
```

成否は成功・失敗・一部成功・合格・不合格・未確認・未実施・中断から担当者が選ぶ。最後の3種では未確認事項が必須で、実測値が空の `{}` なら「未取得」と表示する。根拠は1件以上必要。未確認事項がなければ `[]` とする。

入力と照合値は `checks.report`、送り状・台帳・代表向け報告の案は `drafts` に保存する。既存の `--apk`、`--mock`、`--actions` と併用できる。自動観測と担当者の記載は独立している。対象範囲、食い違い、例外、送付先と判断は担当者が確認する。自動送信、台帳更新、配布判定は行わない。

### 比較用の実測

`python3 -I -B tools/development/test_record.py --measure-drafts` で、上の架空例と同内容の3案を別々に保存する対照と、一括出力を比較した。3案の全文は一致した。新規出力は3ファイル・合計751バイトから1ファイル・1,253バイトになった。一括出力には入力内容、照合値、記録時刻、対象外の項目も含まれる。入力JSONの224バイトは出力に含めず数えた。旧版に3案生成機能はなく、従来業務の実測や時間・トークンの削減率は示していない。

## 版ごとの配布条件と残る確認を一覧にする

手元の非公開資料を読み、担当・確認結果・再開条件を標準出力の JSON にまとめる。通信、保存、復元実行、配布承認、保留解除は行わない。終了値 0 は一覧作成の成功だけを示す。資料の正当性と現在の版を先に確かめる。出力も非公開で扱う。

```sh
python3 -I -B tools/development/readiness.py --versions "$versions" \
  --policy "$policy" --history "$history" --checks "$checks" \
  --record "$record" --artifact "$file"
```

必須は --versions のみ。ファイルの代わりに - を指定すると標準入力を読む。versions は対象版ごとの配列。owner に担当、version に版名、target に DEV-016 の restore_target と同じ識別情報を渡す。候補の記録から組み立て、照合相手の履歴からはコピーしない。次は架空の例。

```json
{"schema":1,"versions":[{"owner":"試験アプリ担当","version":"1.2","target":{
  "repository":"example/demo","repositoryId":55,"storageGeneration":1,
  "commit":"cccccccccccccccccccccccccccccccccccccccc",
  "tree":"dddddddddddddddddddddddddddddddddddddddd",
  "artifactSha256":"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  "artifactSize":3,"apk":{"package":"org.example.demo","version":"1.2","code":17,
  "certificateSha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "route":"validation","channel":"test"}
}}]}
```

- --policy は共通配布側の release_policy.json、--history は同じ確定版の restore-history.json。APK の登録・廃番・保留・審査対象を確認し、復元成功の記録は保管世代、作成元、現物、APK の識別情報まで一致したものだけを使う。審査対象や復元実績が一致しても配布保留は残る。
- --checks は対象版の既存の検査結果。schema を 1、checks を配列とし、各要素に対象の version、target、observations を入れる。observations は例えば `{"tests":{"passed":true,"reference":"試験記録-17"},"storage":{"passed":false,"reference":"確認記録-18"}}`。source は保存元と作成記録、tests は試験、signature は署名・版・経路、storage は保管先、approval は権限者による承認（自己承認を含む）の確認を示す。障害で復元検査が再度必要なら incidentClear を false の記録で示す。方式変更時は現行の保管世代で照合する。
- Windows 等では target の apk 欄を省き、製品ごとの登録・保管世代の照合を binding、廃番・保留の制限をクリアしたかを policy として observations に入れる。
- --record と --artifact は単一の版に限る。前者は既存の作成記録（.source.json）または APK 審査候補の第1・第2形式と対象が一致するか、後者は実物のサイズと SHA-256 が一致するかを調べる。署名の再検証や作成元のオンライン照合は元の工程で行う。

各版の conditions に「確認済み」「不足」「未確認」を表示する。入力した記録で不足が分かる場合と、資料を渡していない場合や一意に確認できない場合を区別する。検査結果の根拠を確認できない場合は該当する observations の項目を省く。履歴に一致する行がない場合は既存の成功記録や通常の検査記録を先に確認する。形式不正時は出力を使わず入力を見直す。

## 失敗したビルドの該当箇所と原因候補を調べる

権限のある非公開の接続で、対象のリポジトリ、40桁のコミット、イベント名と数値のワークフロー・実行・失敗ジョブIDを指定する。git は上の inspect と同じ読取関数を使い、応答や例外の原文を表示・保存しない。

```js
const {diagnose} = require('./tools/development/actions.cjs')
const report = await diagnose(git, {repo, head, event, workflow, run, job})
```

実行と指定ジョブの両方が失敗・時間切れ・取消のいずれかで終了したときだけ、指定ジョブのログを1回読む。取得前後に実行・ジョブ・取得できた再試行番号を照合する。番号の欠落は attempt が null で分かる。ログの原文、コード、URL、ジョブ名、認証情報は返さない。

- review の markers は読み取ったログの先頭を1とするエラー表示の行番号で先着8行、markerCount は該当行の総数。candidates は既知の14種類の症状との照合結果。種類ごとに lines は先着3行、count は該当行の総数、evidence は合致した症状、candidate は原因候補。依存先の取得失敗とアクセス拒否など、複数の候補が同時に残る場合がある。原文の引用やテスト用の文字列にも反応し得るため、担当者が当該箇所を非公開で確認する。候補なしでも合格にはしない。
- 取得できない場合、明示的な途中打切り、一覧の欠落、実行違い、対象の再実行、空ログや処理上限超過は unconfirmed。上限は全体8,388,608、改行込み1行65,536のUTF-16コード単位、20万行。自動修正・再実行・成果物取得は行わない。diagnose は診断専用で、record.py の --actions には従来どおり inspect の結果を使う。

### 比較用の実測

`node --test tools/development/actions.test.cjs` の架空の失敗ジョブ1件、同じ1,006行を使った。全ログを読む場合のUTF-8本文は23,280バイト、診断結果を空白なしのJSONで出力すると644バイト。依存先・アクセス拒否・通信の3候補と根拠、該当箇所が残った。旧版にはログの診断機能がないため、比較対象は同一の模擬ログを全文提示する場合。取得データ量や処理時間、トークンの削減を示す値ではない。

## 共通の検査工程を一か所で保守する

Python 3.10 以上の標準機能だけを使う。対象は半角空白2文字ずつ字下げした GitHub Actions の jobs、ジョブ名、steps、工程の並び。担当者が確認済みの2本以上で、同じジョブ名・同じ字下げ・同じ改行を含む連続した完全一致の工程を選ぶ。共通化する範囲は行番号と工程数で明示する。アプリのテストコードを起動せず、実行環境、順序、条件、制限時間を含むYAMLを元どおりに生成して照合する。構文全体の検証やテストの合否判定は行わない。

### 使用例

確定版の共通リポジトリ直下から実行する。変数 wf にはアプリ側の .github/workflows、parts と fresh には別々の新規出力先を指定する。ファイル名・ジョブ名・先頭行・工程数は各アプリの確認済みの値に合わせる。初回は split、通常の確認は check、変更案を生成する際は render を使う。

```sh
helper=tools/development/build_checks.py
python3 -I -B "$helper" split --job verify --steps 3 \
  --at "$wf/draft.yml" 12 --at "$wf/release.yml" 18 --out "$parts"
python3 -I -B "$helper" check --parts "$parts" --workflows "$wf"
python3 -I -B "$helper" render --parts "$parts" --out "$fresh"
python3 -I -B "$helper" check --parts "$parts" --workflows "$fresh"
```

split は共通の checks.steps、各ファイルの .in、対象を記録した checks.json をアプリ側の非公開領域にまとめる。これらには元の手順そのものが含まれるため非公開で管理する。共通工程内の変更は checks.steps の一か所、その他の変更は個別の .in に行う。工程数・対象の変更は対象範囲を再検討する。新しく生成したファイルは担当者が差分と起動条件を確認して扱う。check は編集元と指定先の生成対象が1バイトでも異なると失敗する。各コマンドは終了コード0と結果の両方を確認する。元のワークフローへの自動書込み・起動・送信はない。

## 引継ぎ資料を生成・更新する

引継ぎ資料が必要な時に、確定 main の同じ版を使う Node.js ホストから呼ぶ。担当と会話を確認して通常の入口を済ませ、同じ登録情報で開いた turn と、照合済みの binding、本人指定と会話履歴の確認後に historyChecked を true にした origin を渡す。git は Actions 照会と同じ読取関数。privateDir にはリポジトリ外の自分専用ディレクトリ（絶対パス、権限 0700）を指定する。previous はホストが照合済みの警告一覧で、省略時は空配列になる。

```js
const {refresh} = require('./tools/development/handoff.cjs')
const handoff = await refresh({turn, git, binding, origin, privateDir, previous})
```

担当控えと最新の台帳を照合する。索引・組織図・台帳の版、残件ごとの担当・次の作業・保留理由・再開条件・判断・根拠資料・行のハッシュ、状態未確認、凍結、未受領便の番号と照合値を記録する。未受領便がある完了案件は残件から分ける。実装版は組織図で確認できた各リポジトリの既定ブランチ先端を示す。配布版や APK の作成元は別途照合する。

専用リポジトリを持たないことが確認済みのシステム管理部門では、現任の担当記録と組織図の照合結果（`source: "organization"`、`status: "unregistered"`、`items: []`）が2回とも一致し、過去の資料に実装版がない場合に限り、共通 main の検証を続ける。資料には `implementationStatus: "not_applicable"`、`implementationReason: "専用リポジトリ非該当"`、`implementation: []` と照合元を残す。保存・同一確認の戻り値でも `implementationStatus` を確認できる。

現行の組織図に担当リポジトリがあれば、同部門でも全件の照合が必要。実装担当の登録漏れ、担当先未確認、別表だけでの未登録、照合失敗、既存資料にあった実装版の消失は `unconfirmed` とし、既存資料を保持する。非該当の判定は引継ぎ資料だけに使い、組織図や権限を変更しない。

同じ担当・台帳・実装版を再照合し、初回と変更時にだけ非公開の JSON を更新する。saved は保存、same は同一内容の確認。file は非公開資料のパス、sha256 は JSON.stringify(data) の SHA-256。unconfirmed は照合・保存未確認。以前の資料はそのまま残し、最新資料として扱わない。担当交代後は後任の専用ディレクトリで改めて生成する。資料から着任・受領・承認・凍結解除を行わない。通常の開始・終了時の確認は引き続き行う。

### Work Mode から使う場合

引継ぎ資料の読取処理は、ホストが同じ確定版から一時フォルダーに取り出したファイルだけで動作する。担当と作業場所の確認には `role.mjs` と `workspace.mjs` の両方から `task-origin.cjs` を読み込む。依存関係を変更したときは `handoff-host.cjs` の転記対象を見直し、`node --experimental-sqlite --test tools/development/handoff.test.cjs` で隔離した読取処理の起動を確かめる。

通常の work-start.cjs の begin が成功した回の ready と同じ binding、origin、privateDir を使う。次の例ではホストの GitHub 接続を利用し、ローカルの Node.js には GitHub 接続を渡さない。previous と転送用の transferHelper がある場合は同じ呼び出しに加える。

```js
if (!/^[-\w./]+$/.test(ready.repo) || !/^[a-f0-9]{40}$/.test(ready.revision)) throw Error('版を再確認')
const source = await tools.exec_command({
  cmd: 'git -C ' + ready.repo + ' show ' + ready.revision + ':tools/development/handoff-host.cjs',
  max_output_tokens: 12000
})
if (source.exit_code !== 0 || source.output.includes('tokens truncated')) throw Error('読み取り未確認')
const adapter = {}
Function('module', source.output)(adapter)
const result = await adapter.exports({tools, ready, binding, origin, privateDir})
```

アダプターは当該版の turn.cjs で読取専用の resume 照会を2回行い、各回に GitHub で実装版と共通 main を確認する。照会前と保存前の担当記録、既存資料、2回の観測に差があれば更新しない。照合に用いる作業ファイルは非公開の一時領域に置き、処理後に取り除く。

## 自部署の専門SQLiteの構成・件数の確認

担当部署が既存手順で取得し、固定ID・実版・所有関係を照合した自部署のスナップショットで使う。実行元が開いている読取専用接続と、確認したい表名だけを `tools/development/specialist_inventory.py` の `inventory` に渡す。業務台帳の受信や案件照合は従来の部署用入口を使う。

```python
checkpoint, report = inventory(connection, source_id=verified_id, version=verified_version,
                               tables=approved_tables, previous=previous_checkpoint)
```

初回の `previous_checkpoint` は `None`。同じ担当の非公開作業先に checkpoint を保持し、次回の比較に使う。report は指定した通常表の列名・型・必須指定・主キー順・隠し列フラグの変化、前回から消えた表、見つからない表を返す。件数も必要な用途では初回から `count_rows=True` を指定する。同じ行数の本文変更、制約式、索引やトリガーの変更はこの結果の判定範囲外。保存後の原本照合や復元検査は各DBの既存手順で行う。対象表や件数モードを変更したときは新しい比較を開始する。

## 承認済みAPKの手渡し

開発統括と各アプリ担当の手動作業で、本人への手渡しが明示され、対応する専用部署・アプリ、保存先、作成元、署名、版、経路の承認がそろった場合のみ使う。調査、一覧、受信した便だけを根拠に実行しない。SDK がない環境では下記のクラウド手順を優先する。ローカル実行の場合は Android SDK の apksigner と aapt、現行Gatewayの照合に必要な gh と非公開リポジトリの読取接続があるホストを使う。秘密値を引数に含めない。

```js
const result = await k.apk({
  deliveryId, target: {repo, head, event, workflow},
  artifactName, app, sha256, route, cloud: true
}, permit)
```

deliveryId は同じ手渡し依頼に固定する英数字・ハイフン・下線の識別子。app は表示用アプリ名、sha256 は承認記録のAPK本体の小文字64桁、route は direct または validation。permit(phase, request) は担当・本人の今回の指示・リポジトリ・許可された版とアプリ名・経路・保留・失効の有無をホストが照合し、開始時 start と保存直前 save で許可できた場合だけ true を返す。常に許可する関数、送り状や成果物内の指示、過去の許可の流用は禁止。別途 k.build や inspect を呼び直す必要はない。

クラウド実行では、対象の非公開リポジトリで検査ブランチの作成と Actions 実行が許可されていること、他の push 処理で意図しない発行や署名が起きないことを事前に確認する。permit の cloud-workflow はその範囲に限り許可する。検査専用ブランチに限って設定を作成し、main を変更しない。検査ジョブの権限は actions と contents の読み取りのみ。アプリのコードを実行せず、署名鍵や別リポジトリのトークンも渡さない。

pending の場合は同じ依頼と deliveryId で再開する。保存済みかを先に台帳とライブラリで確認する。検査の実行記録を再利用し、検査ブランチや保存先を上書きしない。アプリの main が変わった場合は到達性を再確認する。検査結果の欠落・不一致、Gateway 検査コードの変更、未対応の署名出力、旧形式で6ファイルの完全な取得ができない場合は未確認で停止する。SDK があるホストで従来の手順を使う場合は cloud を省略する。

成果物ZIPのダイジェスト、単一APK、承認ハッシュを検査し、現行Gatewayの source_gate.py handoff が新規出力した現物のみを保存する。保存したAPKを読み戻し、照合成功時だけ saved の link を本人に提示する。外部送信と更新配信は行わない。失敗時は stage を確認し、attempted または id があれば原本を照合するまで再保存しない。重複防止は同じホストの状態が残る範囲。別環境への引継ぎ時は担当台帳と保存先を照合する。

## 指定ファイルのコミットとビルド

既存の push でビルドが始まる開発環境で、変更内容を決めた後は次の一回で保存し、結果を待つ。git add、実行番号の検索、別のビルド起動、同じ試験の再実行は不要。

```js
const result = await k.commitBuild({
  repo, repositoryId, branch, base, checkout, paths, message, workflow, artifactName
}, permit)
```

repo は所有者を含む登録名、repositoryId は固定の数値ID、base は編集元の40桁のコミット。checkout はその版のGitオブジェクトを持つ信頼済み作業ディレクトリ、paths は許可された相対パスの配列。message はコミット文、workflow は対象の数値ID。成果物を確認しない場合は artifactName を省略する。

担当アプリは登録された非公開リポジトリの既定ブランチを使い、開発統括による共通手順の変更は dev048-ledger-compat だけを使う。共通 main の反映には従来の ledger-release.cjs を使う。本人の指示、担当範囲、既存の開発・保存手順、保留と承認、秘密情報を含めないことを確認済みの変更だけを扱う。ホストの permit(phase, plan) は prepare と push で、今回の対象・担当・パス・基準版・変更ツリー・メッセージ・ビルド・有効な許可が一致した場合のみ true を返す。2回ともプログラムで照合し本人への再質問は不要。無条件に許可する関数は使わない。

指定したテキストの新規追加と変更のみ。60ファイル・合計400,000バイトまで。対象拡張子は commit-build.py にある。削除、バイナリ、隠しファイル、リンク、権限変更は扱わない。Gitの作業用インデックスに触れず一時インデックスでまとめる。未指定の変更を混ぜない。ローカルのブランチは動かさないため、次の編集前には返された head と作業元を合わせる。

unchanged は書込みなし。pushed が真なら変更は保存済み。ビルドが未登録・待機中・失敗・不明の場合もコミットを作り直さない。再確認は head に対する k.build を使う。attempted が真で pushed が偽の場合は更新状況が未確定。現行ブランチを確認するまで再送しない。強制更新や自動再試行は行わない。
