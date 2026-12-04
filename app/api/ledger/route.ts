import type { NextRequest } from "next/server";
import { fromCSV, sanitizeEntry, type LedgerEntry } from "@/lib/ledger";
import { loadEntries, saveEntries, storeConfigured } from "@/lib/ledgerStore";

/**
 * 実戦の帳簿 API（合言葉なし。2026-12 に長岡さんの指示で外した。Claude も GitHub Actions「帳簿に記帳」から書き込む）
 * GET  /api/ledger                         … 帳簿の全行
 * POST /api/ledger {action:"save", entry}  … 1行を追加・上書き（id で判定）
 * POST /api/ledger {action:"delete", id}   … 1行を消す
 * POST /api/ledger {action:"import", csv, mode:"merge"|"replace"} … 帳簿.csv を取り込む
 * 書き換えのたびに直前の中身を30件まで控えておく（lib/ledgerStore.ts）。
 */

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: NO_STORE });
}

/** 保存先がつながっていなければ返すべきレスポンス、よければ null */
function guard(): Response | null {
  if (!storeConfigured()) return json({ state: "no-store" });
  return null;
}

function sameBet(a: LedgerEntry, b: LedgerEntry) {
  return a.date === b.date && a.race === b.race && a.combo === b.combo && a.amount === b.amount;
}

export async function GET() {
  try {
    const ng = guard();
    if (ng) return ng;
    return json({ state: "ok", entries: await loadEntries() });
  } catch (e) {
    console.error("ledger GET", e);
    return json({ state: "error" }, 500);
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action ?? "");

    const ng = guard();
    if (ng) return ng;
    let entries = await loadEntries();

    if (action === "save") {
      const e = sanitizeEntry(body.entry);
      if (!e) return json({ state: "bad-entry" }, 400);
      const i = entries.findIndex((x) => x.id === e.id);
      if (i >= 0) entries[i] = e;
      else entries.push(e);
    } else if (action === "delete") {
      const id = String(body.id ?? "");
      entries = entries.filter((x) => x.id !== id);
    } else if (action === "import") {
      const rows = fromCSV(String(body.csv ?? ""));
      if (!rows.length) return json({ state: "bad-csv" }, 400);
      if (body.mode === "replace") entries = rows;
      else entries = [...entries, ...rows.filter((r) => !entries.some((x) => sameBet(x, r)))];
    } else {
      return json({ state: "bad-action" }, 400);
    }

    entries.sort((a, b) => a.date.localeCompare(b.date));
    await saveEntries(entries);
    return json({ state: "ok", entries });
  } catch (e) {
    console.error("ledger POST", e);
    return json({ state: "error" }, 500);
  }
}
