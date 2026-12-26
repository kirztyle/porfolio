import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { JOB_STATUSES, dedupeKey, type JobStatus } from "@/lib/jobEmail";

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
