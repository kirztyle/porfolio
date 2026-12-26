"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { JOB_STATUSES, type JobStatus } from "@/lib/jobEmail";
import type { JobApplication } from "@/lib/jobApplications";

/** Lamaran tampil "Idle" jika sudah sekian hari sejak tanggal melamar dan belum ada kemajuan. */
const IDLE_DAYS = 14;

type View = JobStatus | "idle";
type Group = "run" | "good" | "idle" | "end";

const STATUS: Record<JobStatus, string> = {
  applied: "Dilamar",
  viewed: "Dilihat",
  interview: "Interview",
  offer: "Offer",
  rejected: "Ditolak",
  withdrawn: "Dibatalkan",
};
const LABEL: Record<View, string> = { ...STATUS, idle: "Idle" };
const SOURCE: Record<string, string> = { jobstreet: "Jobstreet", linkedin: "LinkedIn", manual: "Manual" };
const GROUP: Record<View, Group> = {
  applied: "run",
  viewed: "run",
  idle: "idle",
  interview: "good",
  offer: "good",
  rejected: "end",
  withdrawn: "end",
};
const LEGEND: [Group, string][] = [
  ["run", "Menunggu kabar"],
  ["good", "Interview atau offer"],
  ["idle", "Idle"],
  ["end", "Ditolak atau batal"],
];
const CHIPS: ("" | View)[] = ["", "applied", "idle", "viewed", "interview", "offer", "rejected", "withdrawn"];
const BLN = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];

type SyncResult = {
  processed: number;
  created: number;
  updated: number;
  ignored: number;
  repaired: number;
  linked: number;
  hasMore: boolean;
  warnings?: string[];
};

type Draft = {
  position: string;
  company: string;
  applied: string; // yyyy-mm-dd
  status: JobStatus;
  source: string;
  location: string;
  link: string;
  notes: string;
};

/* ---------- Tanggal (selalu tanggal lokal, bukan UTC) ---------- */
const pad = (n: number) => String(n).padStart(2, "0");
function localDate(iso: string) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
const todayStr = () => localDate(new Date().toISOString());
const dayNum = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / 864e5;
};
const tgl = (ymd: string) => {
  const [y, m, d] = ymd.split("-");
  return `${+d} ${BLN[+m - 1].slice(0, 3)} ${y}`;
};
const ago = (n: number) => (n < 0 ? "terjadwal" : n === 0 ? "hari ini" : n === 1 ? "kemarin" : `${n} hari lalu`);
const bulan = (k: string) => `${BLN[+k.slice(5) - 1]} ${k.slice(0, 4)}`;
function relTime(iso: string) {
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (min < 1) return "baru saja";
  if (min < 60) return `${min} menit lalu`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} jam lalu`;
  return `${tgl(localDate(iso))}`;
}

/** Tanggal acuan untuk urutan & kelompok bulan: tanggal lamar, kalau tak ada pakai pembaruan/dibuat. */
const refDate = (j: JobApplication) => localDate(j.applied_at ?? j.last_update_at ?? j.created_at);
const age = (j: JobApplication) => (j.applied_at ? dayNum(todayStr()) - dayNum(localDate(j.applied_at)) : 0);
const viewOf = (j: JobApplication): View =>
  (j.status === "applied" || j.status === "viewed") && j.applied_at && age(j) >= IDLE_DAYS ? "idle" : j.status;
const safeUrl = (u: string | null) => !!u && /^https?:\/\//i.test(u);

async function api(url: string, method: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Gagal menyimpan");
  return data;
}

export default function JobTracker({
  initialItems,
  lastSyncAt,
}: {
  initialItems: JobApplication[];
  lastSyncAt: string | null;
}) {
  const [jobs, setJobs] = useState(initialItems);
  const [fStatus, setFStatus] = useState<"" | View>("");
  const [fMonth, setFMonth] = useState("");
  const [q, setQ] = useState("");
  const [src, setSrc] = useState("");
  const [sort, setSort] = useState<"new" | "old">("new");
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const [editing, setEditing] = useState<JobApplication | "new" | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [note, setNote] = useState<{ err: boolean; text: string } | null>(
    lastSyncAt ? { err: false, text: `Sinkron terakhir: ${relTime(lastSyncAt)}.` } : null,
  );
  const [toast, setToast] = useState<{ msg: string; label: string; fn?: () => void } | null>(null);
  const dlg = useRef<HTMLDialogElement>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Tanggal & umur lamaran bergantung zona waktu browser (WIB), sedangkan server render di UTC:
  // render hanya di client supaya tidak terjadi mismatch hidrasi.
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  // Dialog mengikuti state `editing` (null = tertutup).
  useEffect(() => {
    const d = dlg.current;
    if (!d) return;
    if (editing && !d.open) d.showModal();
    if (!editing && d.open) d.close();
  }, [editing]);

  /* ---------- Turunan ---------- */
  const counts = useMemo(() => {
    const c = Object.fromEntries(CHIPS.map((s) => [s, 0])) as Record<"" | View, number>;
    for (const j of jobs) c[viewOf(j)]++;
    c[""] = jobs.length;
    return c;
  }, [jobs]);

  const sources = useMemo(() => {
    const set = new Set(["jobstreet", "linkedin", "manual", ...jobs.map((j) => j.source)]);
    return [...set];
  }, [jobs]);

  const months = useMemo(() => {
    const m: Record<string, Record<Group, number>> = {};
    for (const j of jobs) {
      const k = refDate(j).slice(0, 7);
      (m[k] ??= { run: 0, good: 0, idle: 0, end: 0 })[GROUP[viewOf(j)]]++;
    }
    const keys = Object.keys(m).sort().slice(-8);
    const tot = (k: string) => LEGEND.reduce((a, [g]) => a + m[k][g], 0);
    const max = Math.max(1, ...keys.map(tot));
    return { m, keys, tot, max };
  }, [jobs]);

  const filtered = !!(fStatus || fMonth || q.trim() || src);
  const hit = useMemo(() => {
    const ql = q.trim().toLowerCase();
    const dir = sort === "new" ? -1 : 1;
    return jobs
      .filter(
        (j) =>
          (!fStatus || viewOf(j) === fStatus) &&
          (!fMonth || refDate(j).startsWith(fMonth)) &&
          (!src || j.source === src) &&
          (!ql || `${j.position} ${j.company}`.toLowerCase().includes(ql)),
      )
      .sort((a, b) => dir * (refDate(a).localeCompare(refDate(b)) || a.id - b.id));
  }, [jobs, fStatus, fMonth, q, src, sort]);

  const grouped = useMemo(() => {
    const g = new Map<string, JobApplication[]>();
    for (const j of hit) {
      const k = refDate(j).slice(0, 7);
      if (!g.has(k)) g.set(k, []);
      g.get(k)!.push(j);
    }
    return [...g];
  }, [hit]);

  const run = counts.applied + counts.viewed;
  const good = counts.interview + counts.offer;
  const headline = good
    ? `${good} lamaran sampai tahap interview atau offer`
    : `${run} lamaran masih menunggu kabar`;
  const lead =
    `Dari ${jobs.length} lamaran, ${good ? `${run} masih menunggu kabar, ` : ""}${counts.idle} sudah idle karena lewat ` +
    `${IDLE_DAYS} hari, dan ${counts.rejected} ditolak.${good ? "" : " Belum ada interview atau offer."}`;

  /* ---------- Aksi ---------- */
  function showToast(msg: string, label = "Tutup", fn?: () => void) {
    clearTimeout(toastTimer.current);
    setToast({ msg, label, fn });
    toastTimer.current = setTimeout(() => setToast(null), 7000);
  }

  const replace = (j: JobApplication) => setJobs((prev) => prev.map((x) => (x.id === j.id ? j : x)));

  /** PUT seluruh baris; dipakai untuk ubah status, edit, dan urungkan. */
  async function put(before: JobApplication, after: JobApplication, msg: string) {
    replace(after); // optimistis
    try {
      replace(await api(`/api/job-applications/${after.id}`, "PUT", after));
      showToast(msg, "Urungkan", async () => {
        replace(before);
        try {
          replace(await api(`/api/job-applications/${before.id}`, "PUT", before));
        } catch (e) {
          showToast((e as Error).message);
        }
      });
      return true;
    } catch (e) {
      replace(before);
      showToast((e as Error).message);
      return false;
    }
  }

  function changeStatus(j: JobApplication, status: JobStatus) {
    void put(j, { ...j, status, last_update_at: new Date().toISOString() }, `Status diubah ke ${STATUS[status]}`);
  }

  function openForm(j: JobApplication | null) {
    setEditing(j ?? "new");
    setDraft(
      j
        ? {
            position: j.position,
            company: j.company,
            applied: j.applied_at ? localDate(j.applied_at) : "",
            status: j.status,
            source: j.source,
            location: j.location ?? "",
            link: j.link ?? "",
            notes: j.notes ?? "",
          }
        : { position: "", company: "", applied: todayStr(), status: "applied", source: "manual", location: "", link: "", notes: "" },
    );
  }

  const closeForm = () => setEditing(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!draft || !editing) return;
    // Tanggal lokal jam 12 siang supaya tidak bergeser hari karena zona waktu.
    const applied_at = draft.applied ? new Date(`${draft.applied}T12:00:00`).toISOString() : null;
    const fields = {
      position: draft.position,
      company: draft.company,
      status: draft.status,
      source: draft.source,
      location: draft.location || null,
      link: draft.link || null,
      notes: draft.notes || null,
      applied_at,
    };
    setSaving(true);
    try {
      if (editing === "new") {
        const created: JobApplication = await api("/api/job-applications", "POST", fields);
        setJobs((prev) => [created, ...prev]);
        closeForm();
        showToast("Lamaran ditambahkan", "Urungkan", async () => {
          setJobs((prev) => prev.filter((x) => x.id !== created.id));
          await api(`/api/job-applications/${created.id}`, "DELETE").catch((err) => showToast(err.message));
        });
      } else {
        const after = {
          ...editing,
          ...fields,
          last_update_at: fields.status !== editing.status ? new Date().toISOString() : editing.last_update_at,
        };
        if (await put(editing, after, "Perubahan disimpan")) closeForm();
      }
    } catch (err) {
      showToast((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (editing === "new" || !editing) return;
    const gone = editing;
    closeForm();
    setJobs((prev) => prev.filter((x) => x.id !== gone.id));
    try {
      await api(`/api/job-applications/${gone.id}`, "DELETE");
      showToast("Lamaran dihapus", "Urungkan", async () => {
        try {
          const back: JobApplication = await api("/api/job-applications", "POST", gone);
          setJobs((prev) => [back, ...prev]);
        } catch (err) {
          showToast((err as Error).message);
        }
      });
    } catch (err) {
      setJobs((prev) => [gone, ...prev]);
      showToast((err as Error).message);
    }
  }

  async function sync() {
    setSyncing(true);
    try {
      const res = await fetch("/api/job-applications/sync", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        setNote({ err: true, text: data.error || "Sinkron gagal." });
        return;
      }
      const r = data as SyncResult;
      const parts =
        r.processed === 0
          ? ["Sinkron terakhir: tidak ada email baru."]
          : [
              `Sinkron terakhir: ${r.processed} email diproses, ${r.created} lamaran baru, ${r.updated} diperbarui` +
                (r.ignored ? `, ${r.ignored} bukan notifikasi lamaran.` : "."),
            ];
      if (r.repaired) parts.push(`${r.repaired} data lama dirapikan.`);
      if (r.linked) parts.push(`${r.linked} link lowongan ditambahkan.`);
      if (r.hasMore) parts.push("Masih ada email lain, sinkron lagi.");
      if (r.warnings?.length) parts.push(...r.warnings);
      setNote({ err: !!r.warnings?.length, text: parts.join(" ") });
      const list = await fetch("/api/job-applications");
      if (list.ok) setJobs(await list.json());
    } catch {
      setNote({ err: true, text: "Sinkron gagal (koneksi)." });
    } finally {
      setSyncing(false);
    }
  }

  function reset() {
    setFStatus("");
    setFMonth("");
    setQ("");
    setSrc("");
    setToggled({});
  }

  /* ---------- Tampilan ---------- */
  if (!mounted) return <p className="adm-lead">Memuat lamaran…</p>;

  return (
    <section>
      <div className="jt-sum">
        <div>
          <h1 className="adm-h1">{headline}</h1>
          <p>{lead}</p>
          <div className="jt-acts">
            <button className="adm-btn main" onClick={() => openForm(null)}>
              Tambah lamaran
            </button>
            <button className="adm-btn" onClick={sync} disabled={syncing}>
              {syncing ? "Menyinkronkan…" : "Sinkron Gmail"}
            </button>
          </div>
          {note && (
            <p className={`jt-note${note.err ? " err" : ""}`} role="status">
              {note.text}
            </p>
          )}
        </div>

        <div className="jt-chart">
          <h2>Lamaran terkirim per bulan</h2>
          <div className="jt-bars">
            {months.keys.map((k) => {
              const parts = LEGEND.filter(([g]) => months.m[k][g]);
              const tip = `${bulan(k)}: ${parts.map(([g, l]) => `${months.m[k][g]} ${l.toLowerCase()}`).join(", ")}`;
              return (
                <button
                  key={k}
                  className="jt-bar"
                  aria-pressed={fMonth === k}
                  title={tip}
                  aria-label={tip}
                  onClick={() => {
                    setFMonth(fMonth === k ? "" : k);
                    setToggled({});
                  }}
                >
                  <b>{months.tot(k)}</b>
                  {parts.map(([g]) => (
                    <i
                      key={g}
                      className={`f-${g}`}
                      style={{ height: Math.max(3, (months.m[k][g] / months.max) * 92) }}
                    />
                  ))}
                  <span>{BLN[+k.slice(5) - 1].slice(0, 3)}</span>
                </button>
              );
            })}
          </div>
          <ul className="jt-legend">
            {LEGEND.filter(([g]) => months.keys.some((k) => months.m[k][g])).map(([g, l]) => (
              <li key={g}>
                <i className={`f-${g}`} />
                {l}
              </li>
            ))}
          </ul>
        </div>
      </div>

      <div className="jt-tools">
        <input
          className="adm-field"
          type="search"
          placeholder="Cari posisi atau perusahaan"
          aria-label="Cari lamaran"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setToggled({});
          }}
        />
        <select
          className="adm-field"
          aria-label="Sumber lamaran"
          value={src}
          onChange={(e) => {
            setSrc(e.target.value);
            setToggled({});
          }}
        >
          <option value="">Semua sumber</option>
          {sources.map((s) => (
            <option key={s} value={s}>
              {SOURCE[s] ?? s}
            </option>
          ))}
        </select>
        <select
          className="adm-field"
          aria-label="Urutan"
          value={sort}
          onChange={(e) => {
            setSort(e.target.value as "new" | "old");
            setToggled({});
          }}
        >
          <option value="new">Terbaru dulu</option>
          <option value="old">Terlama dulu</option>
        </select>
      </div>

      <div className="jt-chips" role="group" aria-label="Saring menurut status">
        {CHIPS.map((s) => (
          <button
            key={s || "all"}
            className={counts[s] ? "" : "zero"}
            aria-pressed={fStatus === s}
            onClick={() => {
              setFStatus(s);
              setToggled({});
            }}
          >
            {s ? LABEL[s] : "Semua"} {counts[s]}
          </button>
        ))}
      </div>

      {fStatus === "idle" && (
        <p className="jt-hint">
          Lamaran di sini sudah {IDLE_DAYS} hari atau lebih sejak tanggal melamar dan belum ada kemajuan. Ubah
          statusnya jika sudah ada kabar.
        </p>
      )}

      <div className="jt-res" role="status">
        {filtered && (
          <>
            <span>
              {hit.length} lamaran cocok{fMonth ? ` di ${bulan(fMonth)}` : ""}
            </span>
            <button className="jt-link" onClick={reset}>
              Hapus saringan
            </button>
          </>
        )}
      </div>

      {hit.length === 0 ? (
        <div className="jt-empty">
          {jobs.length === 0 ? (
            <>
              <h2>Belum ada lamaran</h2>
              <p>Klik Sinkron Gmail untuk menarik email dari Jobstreet &amp; LinkedIn, atau tambah manual.</p>
              <button className="adm-btn" onClick={sync} disabled={syncing}>
                Sinkron Gmail
              </button>
            </>
          ) : (
            <>
              <h2>Tidak ada lamaran yang cocok</h2>
              <p>Coba kata kunci lain atau tampilkan semuanya lagi.</p>
              <button className="adm-btn" onClick={reset}>
                Hapus saringan
              </button>
            </>
          )}
        </div>
      ) : (
        grouped.map(([k, list], i) => {
          const idle = list.filter((j) => viewOf(j) === "idle").length;
          const rej = list.filter((j) => j.status === "rejected").length;
          const info = [`${list.length} lamaran`, idle && `${idle} idle`, rej && `${rej} ditolak`]
            .filter(Boolean)
            .join(", ");
          const open = toggled[k] ?? (filtered || i === 0);
          return (
            <details
              key={k}
              className="jt-month"
              open={open}
              onToggle={(e) => {
                const now = (e.currentTarget as HTMLDetailsElement).open;
                if (now !== open) setToggled((t) => ({ ...t, [k]: now }));
              }}
            >
              <summary>
                <h2>{bulan(k)}</h2>
                <span>{info}</span>
              </summary>
              {list.map((j) => (
                <Row key={j.id} j={j} onStatus={changeStatus} onEdit={() => openForm(j)} />
              ))}
            </details>
          );
        })
      )}

      <dialog ref={dlg} className="jt-dialog" aria-labelledby="jt-dt" onClose={() => setEditing(null)}>
        {draft && (
          <form onSubmit={submit}>
            <h2 id="jt-dt">{editing === "new" ? "Tambah lamaran" : "Edit lamaran"}</h2>
            <div className="jt-form">
              <label className="wide">
                Posisi
                <input
                  className="adm-field"
                  required
                  value={draft.position}
                  onChange={(e) => setDraft({ ...draft, position: e.target.value })}
                />
              </label>
              <label className="wide">
                Perusahaan
                <input
                  className="adm-field"
                  required
                  value={draft.company}
                  onChange={(e) => setDraft({ ...draft, company: e.target.value })}
                />
              </label>
              <label>
                Tanggal melamar
                <input
                  className="adm-field"
                  type="date"
                  value={draft.applied}
                  onChange={(e) => setDraft({ ...draft, applied: e.target.value })}
                />
              </label>
              <label>
                Status
                <select
                  className="adm-field"
                  value={draft.status}
                  onChange={(e) => setDraft({ ...draft, status: e.target.value as JobStatus })}
                >
                  {JOB_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {STATUS[s]}
                      {editing !== "new" && editing && s === editing.status && viewOf(editing) === "idle"
                        ? " (tampil Idle)"
                        : ""}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Sumber
                <select
                  className="adm-field"
                  value={draft.source}
                  onChange={(e) => setDraft({ ...draft, source: e.target.value })}
                >
                  {sources.map((s) => (
                    <option key={s} value={s}>
                      {SOURCE[s] ?? s}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Lokasi
                <input
                  className="adm-field"
                  value={draft.location}
                  onChange={(e) => setDraft({ ...draft, location: e.target.value })}
                />
              </label>
              <label className="wide">
                Tautan lowongan
                <input
                  className="adm-field"
                  type="url"
                  placeholder="https://"
                  value={draft.link}
                  onChange={(e) => setDraft({ ...draft, link: e.target.value })}
                />
              </label>
              <label className="wide">
                Catatan
                <textarea
                  className="adm-field"
                  rows={3}
                  value={draft.notes}
                  onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                />
              </label>
            </div>
            <div className="jt-foot">
              {editing !== "new" && (
                <button type="button" className="adm-btn danger" onClick={remove}>
                  Hapus lamaran
                </button>
              )}
              <button type="button" className="adm-btn gap" onClick={closeForm}>
                Batal
              </button>
              <button className="adm-btn main" disabled={saving}>
                {saving ? "Menyimpan…" : "Simpan"}
              </button>
            </div>
          </form>
        )}
      </dialog>

      {toast && (
        <div className="jt-toast" role="status">
          <span>{toast.msg}</span>
          <button
            onClick={() => {
              setToast(null);
              clearTimeout(toastTimer.current);
              toast.fn?.();
            }}
          >
            {toast.label}
          </button>
        </div>
      )}
    </section>
  );
}

function Row({
  j,
  onStatus,
  onEdit,
}: {
  j: JobApplication;
  onStatus: (j: JobApplication, s: JobStatus) => void;
  onEdit: () => void;
}) {
  const v = viewOf(j);
  // Lamaran idle hanya bisa maju ke status akhir; "Idle" sendiri bukan status tersimpan.
  const opts: View[] = v === "idle" ? ["idle", "interview", "offer", "rejected", "withdrawn"] : [...JOB_STATUSES];
  return (
    <article className="jt-row">
      <div className="jt-main">
        <h3>{j.position}</h3>
        <p>
          {j.company}
          {j.location ? `, ${j.location}` : ""}
        </p>
        {j.notes && <p>Catatan: {j.notes}</p>}
      </div>
      <p className="jt-when">
        {j.applied_at ? (
          <>
            <b>{tgl(localDate(j.applied_at))}</b> {ago(age(j))}, {SOURCE[j.source] ?? j.source}
          </>
        ) : (
          <>
            <b>Tanggal lamar tidak diketahui</b> {SOURCE[j.source] ?? j.source}
          </>
        )}
        {j.last_update_at && j.status !== "applied" && (
          <>
            <br />
            Update {tgl(localDate(j.last_update_at))}
          </>
        )}
      </p>
      <select
        className={`jt-st ${GROUP[v]}`}
        aria-label={`Status lamaran ${j.position}`}
        value={v}
        onChange={(e) => {
          const s = e.target.value as View;
          if (s !== "idle") onStatus(j, s);
        }}
      >
        {opts.map((o) => (
          <option key={o} value={o}>
            {LABEL[o]}
          </option>
        ))}
      </select>
      <div className="jt-do">
        {safeUrl(j.link) && (
          <a
            className="adm-btn"
            href={j.link!}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Buka lowongan ${j.position}`}
          >
            Lowongan
          </a>
        )}
        <button className="adm-btn plain" onClick={onEdit} aria-label={`Edit ${j.position}`}>
          Edit
        </button>
      </div>
    </article>
  );
}
