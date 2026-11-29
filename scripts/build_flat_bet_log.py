"""
定額買いシミュレーター（components/FlatBetSimulator.tsx）が使う日別ログを生成する。

対象日: ①11R 1着=1号艇 ②10Rと11Rの3連単が完全一致しない、かつ
見送り7条件（lib/skipRules.ts で有効なもの: 12Rが雨・曇り / 1号艇の勝率差≤-1.0 /
1号艇展示タイム4位以下 / 1号艇以外にチルト0.5以上 / 1号艇チルト0.5以上 / スタート展示の進入が枠なりでない）
に該当しない日。lib/skipRules.ts の条件を変えたらここも合わせて再生成する。
買い目は 12R 3連単の確定オッズ最低（1番人気）1点。払戻は omura_results.csv の実払戻（100円あたり）。
1番人気に入っている艇がフライング・出遅れ（本番STが F / L）の日は返還（収支0・回数に数えない）なので
ログから外し、FLAT_BET_REFUNDS に日付だけ残す。
答え合わせ: omura-boatrace の omura_verify.py が、このログと画面の計算を元データから別に計算した値と突き合わせる。

使い方（omura-boatrace のCSVを指定）:
  python scripts/build_flat_bet_log.py <omura_results.csv> <omura_daily_extra.csv> <omura_12r_odds.csv> <omura_racers.csv>
出力: lib/flatBetLog.ts（毎朝 .github/workflows/update_flat_bet_log.yml が master のデータで作り直す）

2016-10〜2022年の参考データ（omura-boatrace PR #13 の data_2016_2021/ と data_2022/ を1つにつないだCSV）は
最後に old を付けて流すと lib/flatBetLogOld.ts に出す（データが増えないので一度作れば良い）:
  python scripts/build_flat_bet_log.py <results> <daily_extra> <12r_odds> <racers> old
12Rオッズの記録が無い日（2016-10-31〜2017-03-07）は、結果CSVの公式人気（12R_人気=1 なら1番人気決着）で的中を決め、
買い目は fav="不明"・o=0 にする（外れの日は1番人気の目がわからないため）。
"""
import csv, sys, os

res_path, ext_path, odds_path, racers_path = sys.argv[1:5]
OLD = len(sys.argv) > 5 and sys.argv[5] == "old"
SUF = "_OLD" if OLD else ""
out_path = os.path.join(os.path.dirname(__file__), "..", "lib", "flatBetLogOld.ts" if OLD else "flatBetLog.ts")

def read(path):
    with open(path, encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))

res = {r["日付"]: r for r in read(res_path)}
ext = {r["日付"]: r for r in read(ext_path)}
odds = {}
for r in read(odds_path):
    d = r.pop("日付")
    o = {}
    for combo, v in r.items():
        try:
            o[combo] = float(v)
        except ValueError:
            pass
    if o:
        odds[d] = o

# 12R のチルト（枠ごと）と、フライング・出遅れの艇
tilt = {}
fl_boats = {}
for r in read(racers_path):
    if r.get("R") != "12":
        continue
    st = r.get("本番ST", "")
    if "F" in st or "L" in st:
        fl_boats.setdefault(r["日付"], set()).add(r["枠"])
    try:
        t = float(r["チルト"])
    except (ValueError, KeyError):
        continue
    tilt.setdefault(r["日付"], {})[r["枠"]] = t

def num(s):
    try:
        return float(str(s).replace("F", "").replace("L", ""))
    except ValueError:
        return None

rows = []
refunds = []
for d in sorted(res):
    r = res[d]
    if r["11R_1着"] != "1":
        continue
    if (r["10R_1着"], r["10R_2着"], r["10R_3着"]) == (r["11R_1着"], r["11R_2着"], r["11R_3着"]):
        continue
    e = ext.get(d)
    if not e:
        continue
    if d not in odds and r.get("12R_人気", "") == "":
        continue
    if r.get("12R_天気", "") in ("雨", "雪", "曇り"):
        continue
    wd = num(e.get("12R_1号艇勝率差"))
    if wd is not None and wd <= -1.0:
        continue
    ex = num(e.get("12R_1号艇展示タイム順位"))
    if ex is not None and ex >= 4:
        continue
    tl = tilt.get(d, {})
    if any(t >= 0.5 for w, t in tl.items() if w != "1"):
        continue
    if tl.get("1", 0) >= 0.5:
        continue
    if e.get("12R_展示枠なり") == "0":
        continue
    res12 = f'{r["12R_1着"]}-{r["12R_2着"]}-{r["12R_3着"]}'
    if d not in odds:
        # オッズの記録が無い日: 公式人気で的中を決める（1番人気の目は的中日しかわからない）
        if r["12R_人気"] == "1" and r["12R_払戻"]:
            if set(res12.split("-")) & fl_boats.get(d, set()):
                refunds.append(d)
                continue
            rows.append((d, res12, 0, res12, int(r["12R_払戻"])))
        else:
            rows.append((d, "不明", 0, res12, 0))
        continue
    o = odds[d]
    lo = min(o.values())
    ties = [c for c, v in o.items() if v == lo]
    # 最低オッズが同じ目が複数あるときは、結果CSVの公式人気（12R_人気=1）で1番人気を決める
    fav = res12 if (len(ties) > 1 and res12 in ties and r.get("12R_人気") == "1") else ties[0]
    if set(fav.split("-")) & fl_boats.get(d, set()):
        refunds.append(d)  # 買い目の艇がF/L → 返還
        continue
    pay = int(r["12R_払戻"]) if res12 == fav and r["12R_払戻"] else 0
    rows.append((d, fav, o[fav], res12, pay))

hits = sum(1 for x in rows if x[4] > 0)
if OLD:
    lines = [
        'import type { FlatBetRow } from "./flatBetLog";',
        "",
        "/**",
        " * 【参考】2016-10〜2022年の定額買いシミュレーター用の日別ログ。scripts/build_flat_bet_log.py に old を付けて生成（手で編集しない）。",
        " * 見送りサインは2023年以降のデータを見て選んだので、この期間はサインを決めるときに使っていない「初見」の期間。",
        " * 条件・形式は lib/flatBetLog.ts と同じ。12Rオッズの記録が無い日は o=0（外れの日は fav=\"不明\"）。",
        f" * 期間 {rows[0][0]}〜{max(res)}、{len(rows)}日、的中{hits}回、返還{len(refunds)}日。元データは omura-boatrace PR #13。",
        " */",
    ]
else:
    lines = [
    "/**",
    " * 定額買いシミュレーター用の日別ログ。scripts/build_flat_bet_log.py で生成（手で編集しない）。",
    " * 条件: ①②成立かつ見送り7条件（雨/雪・曇り・勝率差≤-1.0・展示4位以下・他艇チルト0.5以上・1号艇チルト0.5以上・進入が枠なりでない）に該当しない日に、",
    " * 12R 3連単の1番人気（確定オッズ最低）を1点買い。pay は的中時の100円あたり払戻（不的中は0）。",
    " * 買い目の艇がF/Lで返還になった日は収支0・回数に数えないので外し、FLAT_BET_REFUNDS に日付だけ置く。",
    f" * 期間 {rows[0][0]}〜{max(res)}（元データの最終日）、{len(rows)}日、的中{hits}回、返還{len(refunds)}日。",
    " */",
    "export type FlatBetRow = {",
    "  /** 日付 YYYY-MM-DD */ d: string;",
    "  /** 買い目（12R 1番人気） */ fav: string;",
    "  /** 確定オッズ */ o: number;",
    "  /** 12R 結果 */ res: string;",
    "  /** 100円あたり払戻（不的中は0） */ pay: number;",
    "};",
    ]
lines += [
    "",
    f'export const FLAT_BET_RANGE{SUF} = {{ from: "{rows[0][0]}", to: "{max(res)}" }};',
    "",
    "/** 返還（買い目の艇がF/L）でログから外した日 */",
    f"export const FLAT_BET_REFUNDS{SUF}: string[] = [" + ", ".join(f'"{d}"' for d in refunds) + "];",
    "",
    f"export const FLAT_BET_LOG{SUF}: FlatBetRow[] = [",
]
for d, fav, o, res12, pay in rows:
    lines.append(f'  {{ d: "{d}", fav: "{fav}", o: {o}, res: "{res12}", pay: {pay} }},')
lines.append("];")
lines.append("")
with open(out_path, "w", encoding="utf-8") as f:
    f.write("\n".join(lines))
print(f"{len(rows)}日 的中{hits}回 返還{len(refunds)}日 -> {out_path}")
