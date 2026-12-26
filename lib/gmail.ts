import "server-only";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";

export type FetchedEmail = {
  messageId: string;
  from: string;
  subject: string;
  date: Date | null;
  text: string | null;
  html: string | null;
};

/**
 * Query pencarian Gmail (sintaks kotak search Gmail; {a b} = OR) untuk notifikasi lamaran
 * Jobstreet & LinkedIn. Job alert LinkedIn dikirim dari alamat lain (jobalerts-noreply).
 */
const GMAIL_QUERY =
  "{from:jobstreet.com from:jobs-noreply@linkedin.com} " +
  '{subject:"berhasil dikirim" subject:"pembaruan lamaran" subject:"lamaran anda" subject:"application"}';

export type GmailAccount = { user: string; pass: string };

/**
 * Akun Gmail yang dibaca: GMAIL_USER/GMAIL_APP_PASSWORD, lalu opsional
 * GMAIL_USER_2/GMAIL_APP_PASSWORD_2 ... sampai _5 (mis. akun terpisah untuk LinkedIn).
 */
export function gmailAccounts(): GmailAccount[] {
  const out: GmailAccount[] = [];
  for (const suffix of ["", "_2", "_3", "_4", "_5"]) {
    const user = process.env[`GMAIL_USER${suffix}`]?.trim();
    const pass = process.env[`GMAIL_APP_PASSWORD${suffix}`]?.replace(/\s+/g, "");
    if (user && pass) out.push({ user, pass });
  }
  return out;
}

export function gmailConfigured() {
  return gmailAccounts().length > 0;
}

/**
 * Ambil email lamaran dari Gmail via IMAP (App Password).
 * `skip` dipanggil per Message-ID agar email yang sudah diproses tidak diunduh ulang.
 * Mengembalikan paling banyak `limit` email terlama yang belum diproses, urut lama -> baru.
 */
export async function fetchJobEmails({
  account: { user, pass },
  since,
  limit,
  skip,
}: {
  account: GmailAccount;
  since: Date;
  limit: number;
  skip: (messageId: string) => boolean;
}): Promise<{ emails: FetchedEmail[]; matched: number }> {
  const client = new ImapFlow({
    host: "imap.gmail.com",
    port: 993,
    secure: true,
    auth: { user, pass },
    logger: false,
  });

  await client.connect();
  try {
    // "All Mail" punya nama lokal berbeda per bahasa akun; cari lewat flag special-use.
    const boxes = await client.list();
    const allMail = boxes.find((b) => b.specialUse === "\\All")?.path ?? "INBOX";
    const lock = await client.getMailboxLock(allMail, { readOnly: true });
    try {
      const uids = (await client.search({ since, gmraw: GMAIL_QUERY }, { uid: true })) || [];
      if (uids.length === 0) return { emails: [], matched: 0 };

      // Tahap 1: envelope saja (ringan) untuk menyaring yang sudah pernah diproses.
      const fresh: { uid: number; messageId: string }[] = [];
      for await (const msg of client.fetch(uids, { envelope: true }, { uid: true })) {
        const messageId = msg.envelope?.messageId || `uid:${user}:${allMail}:${msg.uid}`;
        if (!skip(messageId)) fresh.push({ uid: msg.uid, messageId });
      }
      // Yang terlama dulu: sinkron berikutnya lanjut dari tanggal email terakhir yang diproses.
      const picked = fresh.sort((a, b) => a.uid - b.uid).slice(0, limit);
      if (picked.length === 0) return { emails: [], matched: uids.length };

      // Tahap 2: unduh isi lengkap hanya untuk email baru.
      const idByUid = new Map(picked.map((p) => [p.uid, p.messageId]));
      const sources: { messageId: string; source: Buffer }[] = [];
      for await (const msg of client.fetch(
        picked.map((p) => p.uid),
        { source: true },
        { uid: true },
      )) {
        if (msg.source) sources.push({ messageId: idByUid.get(msg.uid)!, source: msg.source });
      }

      const emails: FetchedEmail[] = [];
      for (const { messageId, source } of sources) {
        const parsed = await simpleParser(source);
        emails.push({
          messageId,
          from: parsed.from?.text ?? "",
          subject: parsed.subject ?? "",
          date: parsed.date ?? null,
          text: parsed.text ?? null,
          html: typeof parsed.html === "string" ? parsed.html : null,
        });
      }
      emails.sort((a, b) => (a.date?.getTime() ?? 0) - (b.date?.getTime() ?? 0));
      return { emails, matched: uids.length };
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }
}
