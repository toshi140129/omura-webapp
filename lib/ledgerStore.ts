/**
 * 帳簿の保存先: Upstash Redis（Vercel の Storage → Marketplace から無料プランで作れる）。
 * Vercel でプロジェクトにつなぐと KV_REST_API_URL / KV_REST_API_TOKEN（または UPSTASH_REDIS_REST_URL / _TOKEN）が自動で入る。
 * REST API を fetch で直接呼ぶので追加パッケージは要らない。サーバー側（app/api/ledger）からだけ使う。
 *
 * 合言葉は 2026-12 に外した（誰でも見られる・書ける）。古い合言葉のキー omura:ledger:pass は使っていない。
 */
import type { LedgerEntry } from "./ledger";
import { fromCSV, sanitizeEntry } from "./ledger";

const KEY_ENTRIES = "omura:ledger:entries";
const KEY_BACKUP = "omura:ledger:backup"; // 書き換え前の中身を新しい順に30件まで残す

function findEnv(suffixes: string[]): string {
  for (const s of suffixes) if (process.env[s]) return process.env[s] as string;
  // 接続時に接頭辞を付けた場合（例 OMURA_KV_REST_API_URL）も拾う
  for (const [k, v] of Object.entries(process.env)) if (v && suffixes.some((s) => k.endsWith(`_${s}`))) return v;
  return "";
}

function conf(): { url: string; token: string } | null {
  const url = findEnv(["KV_REST_API_URL", "UPSTASH_REDIS_REST_URL"]);
  const token = findEnv(["KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_TOKEN"]);
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
}

export function storeConfigured(): boolean {
  return conf() !== null;
}

async function cmd<T = unknown>(...args: (string | number)[]): Promise<T> {
  const c = conf();
  if (!c) throw new Error("store-not-configured");
  const res = await fetch(c.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(args.map(String)),
    cache: "no-store",
  });
  const json = (await res.json().catch(() => ({}))) as { result?: T; error?: string };
  if (!res.ok || json.error) throw new Error(`redis: ${json.error ?? res.status}`);
  return json.result as T;
}

/**
 * 帳簿がまだ空のときだけ、環境変数 LEDGER_SEED_CSV_B64（帳簿.csv を base64 にしたもの）を最初の中身として入れる。
 * これまでの記録を公開リポジトリに置かずに本番へ移すため。1回入れたあとは使わない。
 */
async function seedIfEmpty(): Promise<LedgerEntry[]> {
  const b64 = process.env.LEDGER_SEED_CSV_B64;
  if (!b64) return [];
  const bytes = Uint8Array.from(atob(b64.trim()), (c) => c.charCodeAt(0));
  const rows = fromCSV(new TextDecoder().decode(bytes));
  if (!rows.length) return [];
  // 同時に2回読まれても二重に入らないよう、空のときだけ書く
  const ok = await cmd<string | null>("SET", KEY_ENTRIES, JSON.stringify(rows), "NX");
  return ok === "OK" ? rows : [];
}

export async function loadEntries(): Promise<LedgerEntry[]> {
  let raw = await cmd<string | null>("GET", KEY_ENTRIES);
  if (!raw) {
    const seeded = await seedIfEmpty();
    if (seeded.length) return seeded;
    raw = await cmd<string | null>("GET", KEY_ENTRIES);
  }
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw) as unknown[];
    return arr.map(sanitizeEntry).filter((e): e is LedgerEntry => e !== null);
  } catch {
    return [];
  }
}

export async function saveEntries(entries: LedgerEntry[]): Promise<void> {
  const prev = await cmd<string | null>("GET", KEY_ENTRIES);
  if (prev) {
    await cmd("LPUSH", KEY_BACKUP, JSON.stringify({ at: new Date().toISOString(), entries: JSON.parse(prev) }));
    await cmd("LTRIM", KEY_BACKUP, 0, 29);
  }
  await cmd("SET", KEY_ENTRIES, JSON.stringify(entries));
}
