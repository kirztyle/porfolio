"use client";

import { useMemo, useState } from "react";
import { JOB_STATUSES, type JobStatus } from "@/lib/jobEmail";
import type { JobApplication } from "@/lib/jobApplications";

const STATUS_META: Record<JobStatus, { label: string; className: string }> = {
  applied: { label: "Dilamar", className: "border-teal/50 text-teal" },
  viewed: { label: "Dilihat", className: "border-amber/50 text-amber" },
  interview: { label: "Interview", className: "border-amber bg-amber/10 text-amber" },
  offer: { label: "Offer", className: "border-green bg-green/10 text-green" },
  rejected: { label: "Ditolak", className: "border-red/50 text-red" },
  withdrawn: { label: "Dibatalkan", className: "border-hairline text-dim" },
};

type Draft = {
  id?: number;
  position: string;
  company: string;
  source: string;
  status: JobStatus;
  applied_at: string; // yyyy-mm-dd (input date)
  location: string;
  link: string;
  notes: string;
};

const EMPTY: Draft = {
  position: "",
  company: "",
  source: "manual",
  status: "applied",
  applied_at: "",
  location: "",
  link: "",
  notes: "",
};

type SyncResult = {
  matched: number;
  processed: number;
  created: number;
  updated: number;
  ignored: number;
  repaired: number;
  linked: number;
  hasMore: boolean;
  warnings?: string[];
};

function toDateInput(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  // Tanggal lokal (bukan UTC) supaya lamaran jam 06:00 WIB tidak mundur sehari.
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function formatDate(iso: string | null) {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" });
}

const inputCls =
  "mt-1.5 w-full rounded-sm border border-hairline bg-bg px-3 py-2 font-body text-sm tracking-normal text-primary outline-none focus:border-teal";

export default function JobTracker({ initialItems }: { initialItems: JobApplication[] }) {
  const [items, setItems] = useState(initialItems);
  const [filter, setFilter] = useState<JobStatus | "all">("all");
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const counts = useMemo(() => {
    const c = Object.fromEntries(JOB_STATUSES.map((s) => [s, 0])) as Record<JobStatus, number>;
    for (const it of items) c[it.status] = (c[it.status] ?? 0) + 1;
    return c;
  }, [items]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items
      .filter((it) => filter === "all" || it.status === filter)
      .filter((it) => !q || `${it.position} ${it.company}`.toLowerCase().includes(q))
      .sort((a, b) => {
        const da = new Date(a.applied_at ?? a.last_update_at ?? a.created_at).getTime();
        const db = new Date(b.applied_at ?? b.last_update_at ?? b.created_at).getTime();
        return db - da;
      });
  }, [items, filter, query]);

  async function reload() {
    const res = await fetch("/api/job-applications");
    if (res.ok) setItems(await res.json());
  }

  async function sync() {
    setSyncing(true);
    setSyncMsg(null);
    try {
      const res = await fetch("/api/job-applications/sync", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        setSyncMsg({ ok: false, text: data.error || "Sinkron gagal" });
        return;
      }
      const r = data as SyncResult;
      const warn = r.warnings?.length ? ` ⚠ ${r.warnings.join(" ")}` : "";
      setSyncMsg({
        ok: !warn,
        text:
          (r.processed === 0
            ? "Tidak ada email baru."
            : `${r.processed} email diproses — ${r.created} lamaran baru, ${r.updated} diperbarui` +
              (r.ignored ? `, ${r.ignored} bukan notifikasi lamaran` : "") +
              (r.hasMore ? ". Masih ada email lain, klik sinkron lagi." : ".")) +
          (r.repaired ? ` ${r.repaired} data lama dirapikan.` : "") +
          (r.linked ? ` ${r.linked} link lowongan ditambahkan.` : "") +
          warn,
      });
      await reload();
    } catch {
      setSyncMsg({ ok: false, text: "Sinkron gagal (koneksi)." });
    } finally {
      setSyncing(false);
    }
  }

  function startEdit(it: JobApplication) {
    setDraft({
      id: it.id,
      position: it.position,
      company: it.company,
      source: it.source,
      status: it.status,
      applied_at: toDateInput(it.applied_at),
      location: it.location ?? "",
      link: it.link ?? "",
      notes: it.notes ?? "",
    });
  }

  /** Kirim item lengkap (PUT mengganti semua kolom). Ubah status => catat waktu pembaruan. */
  async function put(it: JobApplication, patch: Partial<JobApplication>) {
    const body = { ...it, ...patch };
    if (patch.status && patch.status !== it.status) body.last_update_at = new Date().toISOString();
    const res = await fetch(`/api/job-applications/${it.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) {
      alert(data.error || "Gagal menyimpan");
      return null;
    }
    setItems((prev) => prev.map((x) => (x.id === data.id ? data : x)));
    return data as JobApplication;
  }

  async function save() {
    if (!draft) return;
    setSaving(true);
    try {
      const payload = { ...draft, applied_at: draft.applied_at || null };
      if (draft.id) {
        const current = items.find((x) => x.id === draft.id);
        if (current && (await put(current, payload as Partial<JobApplication>))) setDraft(null);
      } else {
        const res = await fetch("/api/job-applications", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok) {
          alert(data.error || "Gagal menyimpan");
          return;
        }
        setItems((prev) => [data, ...prev]);
        setDraft(null);
      }
    } finally {
      setSaving(false);
    }
  }

  async function remove(id: number) {
    if (!confirm("Hapus lamaran ini? (Tidak akan muncul lagi saat sinkron ulang.)")) return;
    const res = await fetch(`/api/job-applications/${id}`, { method: "DELETE" });
    if (res.ok) setItems((prev) => prev.filter((x) => x.id !== id));
  }

  const total = items.length;
  const active = counts.applied + counts.viewed + counts.interview;

  return (
    <div>
      {/* Ringkasan */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Total Lamaran" value={total} />
        <Stat label="Masih Berjalan" value={active} accent="text-teal" />
        <Stat label="Interview / Offer" value={counts.interview + counts.offer} accent="text-amber" />
        <Stat label="Ditolak" value={counts.rejected} accent="text-red" />
      </div>

      {/* Aksi */}
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <button
          onClick={sync}
          disabled={syncing}
          className="rounded-sm bg-teal px-4 py-2 font-display text-xs font-semibold tracking-wide text-bg hover:opacity-90 disabled:opacity-50"
        >
          {syncing ? "MENYINKRONKAN..." : "↻ SINKRON GMAIL"}
        </button>
        <button
          onClick={() => setDraft({ ...EMPTY, applied_at: toDateInput(new Date().toISOString()) })}
          className="rounded-sm border border-dashed border-hairline px-4 py-2 font-display text-xs tracking-wide text-muted hover:border-teal hover:text-teal transition-colors"
        >
          + TAMBAH MANUAL
        </button>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Cari posisi / perusahaan..."
          aria-label="Cari lamaran"
          className="min-w-0 flex-1 rounded-sm border border-hairline bg-bg px-3 py-2 font-body text-sm text-primary outline-none focus:border-teal sm:max-w-xs sm:ml-auto"
        />
      </div>

      {syncMsg && (
        <p role="status" className={`mt-3 font-body text-xs ${syncMsg.ok ? "text-muted" : "text-red"}`}>
          {syncMsg.text}
        </p>
      )}

      {/* Filter status */}
      <div className="mt-5 flex flex-wrap gap-2">
        <FilterChip active={filter === "all"} onClick={() => setFilter("all")}>
          Semua ({total})
        </FilterChip>
        {JOB_STATUSES.map((s) => (
          <FilterChip key={s} active={filter === s} onClick={() => setFilter(s)}>
            {STATUS_META[s].label} ({counts[s]})
          </FilterChip>
        ))}
      </div>

      {/* Form tambah / edit */}
      {draft && (
        <div className="mt-5 rounded-sm border border-teal/40 bg-panel2/60 p-5">
          <p className="font-display text-xs tracking-wide text-teal">
            {draft.id ? "EDIT LAMARAN" : "TAMBAH LAMARAN"}
          </p>
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Posisi">
              <input className={inputCls} value={draft.position} onChange={(e) => setDraft({ ...draft, position: e.target.value })} />
            </Field>
            <Field label="Perusahaan">
              <input className={inputCls} value={draft.company} onChange={(e) => setDraft({ ...draft, company: e.target.value })} />
            </Field>
            <Field label="Status">
              <select
                className={inputCls}
                value={draft.status}
                onChange={(e) => setDraft({ ...draft, status: e.target.value as JobStatus })}
              >
                {JOB_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {STATUS_META[s].label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Tanggal Melamar">
              <input
                type="date"
                className={inputCls}
                value={draft.applied_at}
                onChange={(e) => setDraft({ ...draft, applied_at: e.target.value })}
              />
            </Field>
            <Field label="Sumber" hint="cth. jobstreet, linkedin, glints, email HRD">
              <input className={inputCls} value={draft.source} onChange={(e) => setDraft({ ...draft, source: e.target.value })} />
            </Field>
            <Field label="Lokasi">
              <input className={inputCls} value={draft.location} onChange={(e) => setDraft({ ...draft, location: e.target.value })} />
            </Field>
            <div className="sm:col-span-2">
              <Field label="Link Lowongan">
                <input
                  className={inputCls}
                  value={draft.link}
                  placeholder="https://..."
                  onChange={(e) => setDraft({ ...draft, link: e.target.value })}
                />
              </Field>
            </div>
            <div className="sm:col-span-2">
              <Field label="Catatan">
                <textarea
                  rows={3}
                  className={inputCls}
                  value={draft.notes}
                  placeholder="cth. Interview HR 3 Jan, gaji ditawarkan, kontak recruiter..."
                  onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                />
              </Field>
            </div>
          </div>
          <div className="mt-5 flex gap-3">
            <button
              onClick={save}
              disabled={saving}
              className="rounded-sm bg-teal px-4 py-2 font-display text-xs font-semibold tracking-wide text-bg hover:opacity-90 disabled:opacity-50"
            >
              {saving ? "MENYIMPAN..." : "SIMPAN"}
            </button>
            <button
              onClick={() => setDraft(null)}
              className="rounded-sm border border-hairline px-4 py-2 font-display text-xs tracking-wide text-muted hover:text-primary"
            >
              BATAL
            </button>
          </div>
        </div>
      )}

      {/* Daftar */}
      <div className="mt-5 space-y-3">
        {visible.length === 0 && (
          <p className="font-body text-sm text-dim">
            {total === 0
              ? "Belum ada lamaran. Klik SINKRON GMAIL untuk menarik email dari Jobstreet & LinkedIn, atau tambah manual."
              : "Tidak ada lamaran yang cocok dengan filter."}
          </p>
        )}
        {visible.map((it) => (
          <div
            key={it.id}
            className="flex flex-col gap-3 rounded-sm border border-hairline bg-panel2/50 p-4 sm:flex-row sm:items-start sm:justify-between"
          >
            <div className="min-w-0">
              <p className="font-display text-sm font-medium text-primary break-words">
                {it.position}
              </p>
              <p className="mt-0.5 font-body text-xs text-muted break-words">
                {it.company}
                {it.location ? ` · ${it.location}` : ""}
              </p>
              <p className="mt-1.5 font-display text-[10px] tracking-wide text-dim">
                {it.source.toUpperCase()} · DILAMAR {formatDate(it.applied_at).toUpperCase()}
                {it.last_update_at && it.status !== "applied"
                  ? ` · UPDATE ${formatDate(it.last_update_at).toUpperCase()}`
                  : ""}
              </p>
              {it.notes && <p className="mt-2 whitespace-pre-line font-body text-xs text-muted">{it.notes}</p>}
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <select
                value={it.status}
                onChange={(e) => put(it, { status: e.target.value as JobStatus })}
                aria-label={`Status lamaran ${it.position}`}
                className={`rounded-sm border bg-bg px-2 py-1 font-display text-[11px] tracking-wide outline-none ${STATUS_META[it.status].className}`}
              >
                {JOB_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {STATUS_META[s].label}
                  </option>
                ))}
              </select>
              {it.link && (
                <a
                  href={it.link}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Buka lowongan ${it.position} di ${it.source}`}
                  className="rounded-sm border border-teal/50 px-2 py-1 font-display text-[10px] tracking-wide text-teal transition-colors hover:bg-teal hover:text-bg"
                >
                  Lowongan ↗
                </a>
              )}
              <SmallBtn onClick={() => startEdit(it)}>Edit</SmallBtn>
              <SmallBtn danger onClick={() => remove(it.id)}>
                Hapus
              </SmallBtn>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function Stat({ label, value, accent = "text-primary" }: { label: string; value: number; accent?: string }) {
  return (
    <div className="rounded-sm border border-hairline bg-panel2/50 p-4">
      <p className="font-display text-[10px] tracking-[0.15em] text-dim">{label.toUpperCase()}</p>
      <p className={`mt-1 font-display text-2xl font-semibold ${accent}`}>{value}</p>
    </div>
  );
}

function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={`rounded-sm px-2.5 py-1 font-display text-[11px] tracking-wide transition-colors ${
        active ? "bg-teal text-bg" : "border border-hairline text-muted hover:text-primary"
      }`}
    >
      {children}
    </button>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block font-display text-[10px] tracking-[0.15em] text-dim">
        {label.toUpperCase()}
        {children}
      </label>
      {hint && <p className="mt-1 font-body text-[11px] text-dim">{hint}</p>}
    </div>
  );
}

function SmallBtn({
  children,
  onClick,
  danger,
}: {
  children: React.ReactNode;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      className={`rounded-sm border border-hairline px-2 py-1 font-display text-[10px] tracking-wide transition-colors ${
        danger ? "text-red hover:border-red" : "text-muted hover:border-teal hover:text-teal"
      }`}
    >
      {children}
    </button>
  );
}
