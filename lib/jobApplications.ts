import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { JOB_STATUSES, clean, dedupeKey, type JobStatus } from "@/lib/jobEmail";

export type JobApplication = {
  id: number;
  position: string;
  company: string;
  source: string;
  status: JobStatus;
  applied_at: string | null;
  last_update_at: string | null;
  location: string | null;
  link: string | null;
  notes: string | null;
  created_at: string;
};

const COLUMNS =
  "id, position, company, source, status, applied_at, last_update_at, location, link, notes, created_at";

/** Data privat: hanya dipanggil dari halaman/route admin yang sudah terautentikasi. */
export async function getJobApplications(): Promise<JobApplication[]> {
  const { data, error } = await createAdminClient()
    .from("job_applications")
    .select(COLUMNS)
    .order("applied_at", { ascending: false, nullsFirst: false })
    .order("id", { ascending: false });
  if (error) {
    // Tabel belum dibuat (migration 004 belum dijalankan) -> tampilkan kosong, jangan crash admin.
    console.error("getJobApplications:", error.message);
    return [];
  }
  return (data ?? []) as JobApplication[];
}

/** Waktu email terakhir dicatat oleh sinkron (tombol admin maupun cron harian). */
export async function getLastSyncAt(): Promise<string | null> {
  const { data } = await createAdminClient()
    .from("job_application_emails")
    .select("created_at")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data?.created_at as string | undefined) ?? null;
}

/**
 * Ubah link redirect tracking Jobstreet (url.jobstreet.com/...) jadi URL lowongan permanen,
 * mis. https://id.jobstreet.com/id/job/96643045. Kalau gagal, kembalikan link aslinya
 * (tetap bisa dibuka di browser selama tracking-nya masih berlaku).
 */
export async function resolveJobLink(url: string): Promise<string> {
  // Hanya redirect tracking Jobstreet; link lain (mis. LinkedIn) sudah final.
  if (!/^https?:\/\/url\.jobstreet\.com\//i.test(url)) return url;
  try {
    const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(5000) });
    const location = res.headers.get("location");
    if (!location) return url;
    const target = new URL(location, url);
    const id = target.pathname.match(/\/job\/(\d+)/)?.[1];
    return id ? `${target.origin}${target.pathname.slice(0, target.pathname.indexOf("/job/"))}/job/${id}` : url;
  } catch {
    return url;
  }
}

/** Jalankan `fn` untuk tiap item dengan paralel terbatas. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

function time(iso: string | null) {
  return iso ? new Date(iso).getTime() : 0;
}

/**
 * Rapikan data lama hasil parser versi awal: nama perusahaan berisi placeholder/link tracking
 * Jobstreet. Baris yang setelah dibersihkan ternyata sama dengan baris lain (mis. "Dilamar" kotor
 * + "Ditolak" bersih dari email pembaruan) digabung jadi satu. Aman dijalankan berulang.
 */
export async function repairJobApplications(
  db: ReturnType<typeof createAdminClient>,
): Promise<{ cleaned: number; merged: number }> {
  const { data, error } = await db.from("job_applications").select(COLUMNS + ", dedupe_key");
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as unknown as (JobApplication & { dedupe_key: string })[];

  const byKey = new Map(rows.map((r) => [r.dedupe_key, r]));
  let cleaned = 0;
  let merged = 0;

  for (const row of rows) {
    const position = clean(row.position);
    const company = clean(row.company);
    if (position === row.position && company === row.company) continue;
    if (!position || !company) continue;

    const key = dedupeKey(row.source, position, company);
    const target = byKey.get(key);

    if (!target || target.id === row.id) {
      const { error: e } = await db
        .from("job_applications")
        .update({ position, company, dedupe_key: key })
        .eq("id", row.id);
      if (e) throw new Error(e.message);
      byKey.delete(row.dedupe_key);
      Object.assign(row, { position, company, dedupe_key: key });
      byKey.set(key, row);
      cleaned++;
      continue;
    }

    // Gabung ke target: tanggal lamar paling awal, status dari pembaruan paling baru.
    const newer = time(row.last_update_at) > time(target.last_update_at) ? row : target;
    const appliedTimes = [row.applied_at, target.applied_at].filter(Boolean) as string[];
    const patch = {
      status: newer.status,
      last_update_at: newer.last_update_at,
      applied_at: appliedTimes.sort((a, b) => time(a) - time(b))[0] ?? null,
      location: target.location ?? row.location,
      link: target.link ?? row.link,
      notes: [target.notes, row.notes].filter(Boolean).join("\n") || null,
    };
    const results = await Promise.all([
      db.from("job_applications").update(patch).eq("id", target.id),
      db.from("job_application_emails").update({ application_id: target.id }).eq("application_id", row.id),
    ]);
    const err = results.find((r) => r.error)?.error;
    if (err) throw new Error(err.message);
    const { error: delErr } = await db.from("job_applications").delete().eq("id", row.id);
    if (delErr) throw new Error(delErr.message);

    Object.assign(target, patch);
    byKey.delete(row.dedupe_key);
    merged++;
  }

  return { cleaned, merged };
}

function optText(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

const INVALID = Symbol("invalid");

function optDate(v: unknown): string | null | typeof INVALID {
  if (v === null || v === undefined || v === "") return null;
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? INVALID : d.toISOString();
}

/** Validasi body POST/PUT dari form admin. Mengembalikan pesan error (string) kalau tidak valid. */
export function parseJobApplicationBody(b: Record<string, unknown>) {
  const position = optText(b.position);
  const company = optText(b.company);
  if (!position || !company) return "Posisi dan perusahaan wajib diisi";

  const status = String(b.status || "applied") as JobStatus;
  if (!JOB_STATUSES.includes(status)) return "Status tidak valid";

  const applied_at = optDate(b.applied_at);
  const last_update_at = optDate(b.last_update_at);
  if (applied_at === INVALID || last_update_at === INVALID) return "Tanggal tidak valid";

  const source = (optText(b.source) ?? "manual").toLowerCase();
  return {
    position,
    company,
    source,
    status,
    applied_at,
    last_update_at,
    location: optText(b.location),
    link: optText(b.link),
    notes: optText(b.notes),
    dedupe_key: dedupeKey(source, position, company),
  };
}
