# 開発中の照合と試験を繰り返すとき

確定mainの同じ版を取得し、リポジトリ直下で実行する。入力は権限のある資料の非公開コピーに限る。ここでは照合や模擬試験の事実だけを記録する。既存の署名検査、復旧元の確認、実機試験、配布承認、本人判断や凍結の条件は変わらない。共通処理からの送信・配布・原本の書き換えはない。結果を使う前に版とハッシュを照合する。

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
