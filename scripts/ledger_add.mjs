/**
 * 本番の帳簿に1行を記帳する（GitHub Actions「帳簿に記帳」が動かす。Claude からも使う）。
 *   node --no-warnings scripts/ledger_add.mjs --date 2026-12-04 --amount 55000
 *   node --no-warnings scripts/ledger_add.mjs --date 2026-12-04 --action delete
 * 同じ日・同じレースの行がすでにあれば、その行を上書きする（指定しなかった項目は元の値のまま）。
 * 買い目を空にすると、その日の12R「3連単1番人気」（boatrace.jp の最終オッズ）を入れる。
 * 結果・払戻を空にすると、レースが終わっていれば boatrace.jp の結果から自動で埋める（1点買いだけ）。
 * Node 22.18 以降（.ts をそのまま読める版）が必要。
 */
import { autoPayout, combosOf, DEFAULT_AMOUNT, DEFAULT_METHOD, normalizeCombo, summarize } from "../lib/ledger.ts";

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith("--")) args[a.slice(2)] = process.argv[i + 1] ?? "";
  if (a.startsWith("--")) i++;
}
const val = (k) => String(args[k] ?? process.env[`LEDGER_${k.toUpperCase()}`] ?? "").normalize("NFKC").trim();

const APP = (val("app") || "https://omura-webapp.vercel.app").replace(/\/$/, "");
const action = val("action") || "save";
const date = val("date");
const race = val("race") || "12R";
const dryRun = ["1", "true", "yes"].includes(val("dry_run").toLowerCase());

function fail(msg) {
  console.error(`NG: ${msg}`);
  process.exit(1);
}
if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail(`日付は 2026-12-04 の形で入れてください（入力: "${date}"）`);

async function api(method, body) {
  const res = await fetch(`${APP}/api/ledger`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({ state: `http-${res.status}` }));
  if (json.state !== "ok") fail(`帳簿APIの答えが ok ではありません: ${JSON.stringify(json)}（合言葉つきの古い版が動いていませんか）`);
  return json.entries ?? [];
}

const yen = (n) => `${Number(n).toLocaleString("ja-JP")}円`;

const entries = await api("GET");
const same = entries.filter((e) => e.date === date && e.race === race);
if (same.length > 1) fail(`${date} ${race} の行が ${same.length} 件あります。アプリの画面で直してください`);
const old = same[0];

if (action === "delete") {
  if (!old) fail(`${date} ${race} の行はありません`);
  console.log(`消す行: ${JSON.stringify(old)}`);
  if (dryRun) console.log("（お試しなので消していません）");
  else await api("POST", { action: "delete", id: old.id });
  if (!dryRun) console.log("消しました");
  process.exit(0);
}
if (action !== "save") fail(`action は save か delete です（入力: "${action}"）`);

// boatrace.jp（アプリの /api/race 経由）から1番人気と結果を取る
let race12 = null;
try {
  const r = await fetch(`${APP}/api/race?date=${date}`);
  if (r.ok) race12 = await r.json();
} catch {
  /* 取れなくても手入力の値で記帳する */
}

let combo = val("combo") ? combosOf(val("combo")).join(",") : old?.combo ?? "";
if (!combo) {
  if (!race12?.favorite?.combos?.length) fail("買い目が空で、1番人気も取れませんでした。--combo 1-2-3 のように入れてください");
  combo = race12.favorite.combos[0];
  console.log(`買い目は1番人気 ${combo}（${race12.favorite.odds}倍・最終オッズ）を入れました。買った時と違えば --combo で直してください`);
}
const amount = val("amount") ? Number(val("amount").replace(/[^0-9]/g, "")) : old?.amount ?? DEFAULT_AMOUNT;
if (!(amount > 0)) fail("購入額が0円です");

let result = val("result") ? (val("result").includes("返還") ? "返還" : normalizeCombo(val("result"))) : old?.result ?? "";
let payout = val("payout") !== "" ? Number(val("payout").replace(/[^0-9]/g, "")) : null;
if (!result && race12?.result?.combo) result = race12.result.combo;
if (payout == null && result) {
  payout = autoPayout(combo, amount, result, result === race12?.result?.combo ? race12.result.pay : null);
  if (payout == null && old?.result === result && old?.combo === combo) payout = old.payout;
  if (payout == null) fail(`的中（${result}）ですが払戻が分かりません。--payout で払戻の円を入れてください`);
}
if (payout == null) payout = 0;

const entry = {
  id: old?.id ?? "",
  date,
  venue: "大村",
  race,
  method: val("method") || old?.method || DEFAULT_METHOD,
  combo,
  amount,
  result,
  payout,
  memo: val("memo") || old?.memo || "",
};

console.log(`${old ? "上書き" : "新しく記帳"}: ${date} ${race} ${entry.method} ${combo} ${yen(amount)} → ${
  result ? (result === "返還" ? "返還" : `${result}（${payout > 0 ? `的中 払戻 ${yen(payout)}` : "ハズレ"}）`) : "結果待ち"
}${entry.memo ? ` メモ: ${entry.memo}` : ""}`);

if (dryRun) {
  console.log("（お試しなので書き込んでいません）");
  process.exit(0);
}
const after = await api("POST", { action: "save", entry });
const s = summarize(after);
console.log(
  `記帳しました。帳簿: 購入${s.bets}回・的中${s.hits}回・回収率${s.roi == null ? "—" : s.roi.toFixed(1) + "%"}・累計収支 ${
    s.total >= 0 ? "+" : "−"
  }${yen(Math.abs(s.total))}・現在${s.streak}連敗・結果待ち${s.pending}件`,
);
