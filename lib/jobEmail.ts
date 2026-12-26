/**
 * Parser email notifikasi lamaran kerja: Jobstreet & LinkedIn (versi ID & EN).
 * Murni (tanpa I/O) supaya gampang dites dan dipakai ulang di route sinkron.
 */

export const JOB_STATUSES = [
  "applied",
  "viewed",
  "interview",
  "offer",
  "rejected",
  "withdrawn",
] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];

export type ParsedJobEmail = {
  source: string;
  position: string;
  company: string;
  /** "applied" = konfirmasi lamaran terkirim; selain itu = pembaruan status. */
  status: JobStatus;
  /** Link lowongan. Jobstreet: redirect tracking (di-resolve saat sinkron); LinkedIn: sudah final. */
  link?: string;
  location?: string;
};

/**
 * Cari href kartu lowongan yang dilamar: anchor yang teksnya memuat "Dilamar pada"/"Applied on",
 * atau diawali nama posisi. Rekomendasi lowongan lain di email tidak cocok dengan dua kriteria ini.
 */
export function extractJobLink(html: string, position: string): string | undefined {
  const pos = normalizeText(position).toLowerCase();
  for (const m of html.matchAll(/<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const text = normalizeText(htmlToText(m[2])).toLowerCase();
    if (/dilamar pada|applied on/.test(text) || (pos && text.startsWith(pos))) {
      const href = m[1].replace(/&amp;/g, "&");
      if (/^https?:\/\//i.test(href)) return href;
    }
  }
  return undefined;
}

/** Hapus karakter tak terlihat (Jobstreet menyisipkan zero-width space di tanggal) & rapikan spasi. */
export function normalizeText(s: string): string {
  return s
    .replace(/[\u200b-\u200d\u2060\ufeff\u00ad\u034f]/g, "")
    .replace(/[\u00a0\u202f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|tr|td|h\d|li)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

/**
 * Rapikan nama hasil regex. Versi plain-text email Jobstreet menempelkan placeholder tracking
 * & link tepat setelah nama perusahaan ("PT X %%str_to_replace_open_tracking%% jobstreet [https://...]"),
 * jadi potong di situ, lalu buang spasi & titik di ujung ("PT Nirwana Lestari." -> "PT Nirwana Lestari").
 */
export function clean(s: string | undefined): string {
  return normalizeText(s ?? "")
    .replace(/\s*(%%|\[|<?https?:\/\/).*$/i, "")
    .replace(/[\s.,]+$/, "");
}

/** Kunci dedupe; harus sama dengan kolom `dedupe_key` di job_applications. */
export function dedupeKey(source: string, position: string, company: string): string {
  return [source, position, company].map((s) => normalizeText(s).toLowerCase()).join("|");
}

function detectUpdateStatus(text: string): JobStatus | null {
  const t = text.toLowerCase();
  if (
    /tidak akan mengalami kemajuan|tidak (akan )?melanjutkan|tidak lolos|belum berhasil|not (be )?progress|unsuccessful|not (be )?moving forward|decided not to/.test(t)
  ) {
    return "rejected";
  }
  if (/wawancara|interview/.test(t)) return "interview";
  if (/penawaran kerja|job offer|\boffer\b/.test(t)) return "offer";
  if (/telah dilihat|sudah dilihat|dilihat oleh|was viewed|has been viewed|viewed your application/.test(t)) {
    return "viewed";
  }
  return null;
}

type EmailInput = {
  from: string;
  subject: string;
  text?: string | null;
  html?: string | null;
};

/**
 * Kembalikan null kalau email bukan notifikasi lamaran yang dikenali
 * (mis. rekomendasi lowongan / job alert).
 */
export function parseJobEmail(input: EmailInput): ParsedJobEmail | null {
  const from = input.from.toLowerCase();
  if (from.includes("jobstreet")) return parseJobstreet(input);
  if (from.includes("linkedin")) return parseLinkedIn(input);
  return null;
}

function parseJobstreet(input: EmailInput): ParsedJobEmail | null {
  const subject = normalizeText(input.subject);
  // Utamakan HTML: versi plain-text Jobstreet berisi link tracking yang menyusup ke kalimat.
  const body = normalizeText(input.html ? htmlToText(input.html) : input.text || "");
  const source = "jobstreet";

  // 1) Konfirmasi lamaran terkirim.
  //    ID: "Lamaranmu untuk posisi X berhasil dikirim ke Y. Setiap perusahaan ..."
  //    EN: "Your application for X was successfully submitted to Y."
  const applied =
    body.match(/lamaranmu untuk posisi (.+?) berhasil dikirim(?:kan)? ke (.+?)(?: \. | Setiap perusahaan| Hai |\.\s*$)/i) ??
    body.match(/application for (.+?) (?:was|has been) (?:successfully )?(?:sent|submitted) to (.+?)(?: \. |\. |\.\s*$)/i);
  if (applied && /berhasil dikirim|successfully (sent|submitted)|application (was )?sent/i.test(subject + " " + body)) {
    const position = clean(applied[1]);
    const company = clean(applied[2]);
    if (position && company) return { source, position, company, status: "applied", link: jobLink(input.html, position) };
  }

  // 2) Pembaruan status.
  //    Subjek: "Pembaruan lamaran untuk X di Y" / "Application update for X at Y"
  //    Isi:    "lamaranmu untuk posisi X yang diiklankan oleh Y sepertinya tidak akan ..."
  const isUpdate = /^(pembaruan lamaran|application update|update on your application)/i.test(subject);
  if (isUpdate) {
    const status = detectUpdateStatus(body) ?? detectUpdateStatus(subject);
    if (!status) return null;

    const fromBody =
      body.match(/lamaranmu untuk posisi (.+?) yang diiklankan oleh (.+?) (?:sepertinya|telah|sudah|tidak|akan)/i) ??
      body.match(/application for (.+?) (?:advertised by|with|at) (.+?) (?:is|was|has|will)/i);
    // Posisi greedy: nama posisi lebih mungkin mengandung " di " daripada nama perusahaan.
    const fromSubject =
      subject.match(/^pembaruan lamaran untuk (.+) di (.+)$/i) ??
      subject.match(/^(?:application update|update on your application) for (.+) at (.+)$/i);
    const m = fromBody ?? fromSubject;
    if (!m) return null;

    const position = clean(m[1]);
    const company = clean(m[2]);
    if (position && company) return { source, position, company, status, link: jobLink(input.html, position) };
  }

  return null;
}

function jobLink(html: string | null | undefined, position: string) {
  return html ? extractJobLink(html, position) : undefined;
}

function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** "https://www.linkedin.com/comm/jobs/view/123/?trackingId=..." -> "https://www.linkedin.com/jobs/view/123/" */
function linkedInJobLink(html: string | null | undefined, position: string): string | undefined {
  if (!html) return undefined;
  const pos = normalizeText(position).toLowerCase();
  let first: string | undefined;
  for (const m of html.matchAll(/<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const id = m[1].match(/linkedin\.com\/(?:comm\/)?jobs\/view\/(\d+)/i)?.[1];
    if (!id) continue;
    const url = `https://www.linkedin.com/jobs/view/${id}/`;
    // Kartu lowongan yang dilamar muncul pertama; rekomendasi "lowongan serupa" setelahnya.
    first ??= url;
    if (normalizeText(htmlToText(m[2])).toLowerCase() === pos) return url;
  }
  return first;
}

/**
 * LinkedIn (jobs-noreply@linkedin.com).
 *  Konfirmasi: subjek "Muhammad, lamaran Anda sudah dikirim ke PT X" / "..., your application was sent to PT X";
 *              isi "... PT X <Posisi> PT X · <Lokasi> Diterapkan pada 21 Desember 2026 ..."
 *  Pembaruan (best effort): subjek "Your application to <Posisi> at PT X" / "Lamaran Anda untuk <Posisi> di PT X".
 */
function parseLinkedIn(input: EmailInput): ParsedJobEmail | null {
  const subject = normalizeText(input.subject);
  const body = normalizeText(input.html ? htmlToText(input.html) : input.text || "");
  const source = "linkedin";

  const sent = subject.match(/(?:lamaran anda (?:sudah|telah) dikirim ke|your application was sent to) (.+)$/i);
  if (sent) {
    const company = clean(sent[1]);
    const c = escapeRegExp(company);
    // Nama perusahaan muncul beberapa kali (preheader, judul, kartu). Posisi ada di antara dua
    // kemunculan terakhir: "... PT X <Posisi> PT X · Lokasi"; `.*` greedy melompati yang awal.
    const card = body.match(
      new RegExp(`.*${c} (.+?) ${c} · (.+?) (?:Diterapkan pada|Dilamar pada|Applied on)`, "i"),
    );
    const position = clean(card?.[1]);
    if (!company || !position) return null;
    return {
      source,
      position,
      company,
      status: "applied",
      location: clean(card?.[2]) || undefined,
      link: linkedInJobLink(input.html, position),
    };
  }

  const update =
    subject.match(/^(?:.+?, )?your application to (.+) at (.+)$/i) ??
    subject.match(/^(?:.+?, )?lamaran anda untuk (.+) di (.+)$/i);
  if (update) {
    const status = detectUpdateStatus(body);
    if (!status) return null;
    const position = clean(update[1]);
    const company = clean(update[2]);
    if (!position || !company) return null;
    return { source, position, company, status, link: linkedInJobLink(input.html, position) };
  }

  return null;
}
