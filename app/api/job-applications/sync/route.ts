import { NextRequest, NextResponse } from "next/server";
import { isAuthenticated } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchJobEmails, gmailAccounts, gmailConfigured, type FetchedEmail } from "@/lib/gmail";
import { dedupeKey, parseJobEmail } from "@/lib/jobEmail";
import {
  mapLimit,
  repairJobApplications,
  resolveJobLink,
  type JobApplication,
} from "@/lib/jobApplications";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Email per sinkron; sisanya diambil di klik berikutnya (menjaga di bawah batas waktu serverless). */
const BATCH = 150;
/** Email yang lebih tua dari ini tidak dibaca. */
const LOOKBACK_DAYS = 180;

/** Tombol "Sinkron Gmail" di admin (sesi login). */
export async function POST() {
  if (!(await isAuthenticated())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return runSync();
}

/**
 * Sinkron harian oleh Vercel Cron (lihat vercel.json). Vercel mengirim
 * `Authorization: Bearer $CRON_SECRET` bila env CRON_SECRET diset.
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return runSync();
}

async function runSync() {
  if (!gmailConfigured()) {
    return NextResponse.json(
      { error: "Gmail belum dikonfigurasi. Isi GMAIL_USER dan GMAIL_APP_PASSWORD di environment." },
      { status: 400 },
    );
  }

  const db = createAdminClient();

  let repaired = { cleaned: 0, merged: 0 };
  try {
    repaired = await repairJobApplications(db);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return NextResponse.json({ error: `${msg} — sudah menjalankan migration 004?` }, { status: 500 });
  }

  const [{ data: seenRows, error: seenErr }, { data: appRows, error: appErr }] = await Promise.all([
    db.from("job_application_emails").select("message_id, application_id, kind, received_at"),
    db.from("job_applications").select("id, dedupe_key, status, applied_at, last_update_at, link"),
  ]);
  if (seenErr || appErr) {
    return NextResponse.json(
      { error: (seenErr ?? appErr)!.message + " — sudah menjalankan migration 004?" },
      { status: 500 },
    );
  }

  const seen = new Set((seenRows ?? []).map((r) => r.message_id as string));
  // Jendela tetap (bukan "sejak email terakhir"): akun Gmail yang baru ditambahkan tetap
  // terbaca riwayatnya. Murah, karena email yang sudah diproses disaring lewat envelope saja.
  const since = new Date(Date.now() - LOOKBACK_DAYS * 86400_000);

  // Lamaran tanpa link (diimpor sebelum fitur link ada): ambil ulang email
  // konfirmasinya supaya link lowongan bisa diisi.
  const withoutLink = new Set((appRows ?? []).filter((r) => !r.link).map((r) => r.id as number));
  // message_id -> id lamaran asalnya (dipasang langsung, tanpa mencocokkan nama lagi).
  const refetch = new Map(
    (seenRows ?? [])
      .filter((r) => r.kind === "applied" && withoutLink.has(r.application_id as number))
      .map((r) => [r.message_id as string, r.application_id as number]),
  );

  // Baca tiap akun Gmail; satu akun gagal tidak menggagalkan yang lain.
  const accounts = gmailAccounts();
  const perAccount = Math.max(50, Math.floor(BATCH / accounts.length));
  const fetchedEmails: FetchedEmail[] = [];
  const warnings: string[] = [];
  let matched = 0;
  let hasMore = false;
  for (const account of accounts) {
    try {
      const r = await fetchJobEmails({
        account,
        since,
        limit: perAccount,
        skip: (id) => (seen.has(id) && !refetch.has(id)) || fetchedEmails.some((m) => m.messageId === id),
      });
      fetchedEmails.push(...r.emails);
      matched += r.matched;
      if (r.emails.length === perAccount) hasMore = true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      warnings.push(
        /auth|credential|login/i.test(msg)
          ? `Login Gmail ${account.user} gagal. Pastikan IMAP aktif dan password-nya App Password (bukan password akun).`
          : `Gagal membaca Gmail ${account.user}: ${msg}`,
      );
    }
  }
  if (warnings.length === accounts.length) {
    return NextResponse.json({ error: warnings.join(" ") }, { status: 502 });
  }
  // Urut lama -> baru lintas akun supaya konfirmasi diproses sebelum pembaruan status.
  fetchedEmails.sort((a, b) => (a.date?.getTime() ?? 0) - (b.date?.getTime() ?? 0));
  const fetched = { emails: fetchedEmails, matched };

  type AppRow = Pick<JobApplication, "id" | "status" | "applied_at" | "last_update_at" | "link">;
  const byKey = new Map<string, AppRow>(
    (appRows ?? []).map((r) => [r.dedupe_key as string, r as AppRow]),
  );

  let created = 0;
  let updated = 0;
  let ignored = 0;
  let linked = 0;
  const emailRows: Record<string, unknown>[] = [];

  // Resolve link tracking -> URL lowongan, hanya untuk lamaran yang belum punya link.
  const parsedMails = fetched.emails.map((mail) => ({ mail, parsed: parseJobEmail(mail) }));
  const toResolve = parsedMails.filter(({ mail, parsed }) => {
    if (!parsed?.link) return false;
    if (refetch.has(mail.messageId)) return true;
    const existing = byKey.get(dedupeKey(parsed.source, parsed.position, parsed.company));
    return !existing?.link;
  });
  const resolved = new Map<string, string>();
  await mapLimit(toResolve, 8, async ({ parsed }) => {
    resolved.set(parsed!.link!, await resolveJobLink(parsed!.link!));
  });

  for (const { mail, parsed } of parsedMails) {
    const link = parsed?.link ? resolved.get(parsed.link) : undefined;

    const refetchAppId = refetch.get(mail.messageId);
    if (refetchAppId !== undefined) {
      if (link) {
        const { error } = await db.from("job_applications").update({ link }).eq("id", refetchAppId);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        linked++;
      }
      continue;
    }

    const receivedAt = (mail.date ?? new Date()).toISOString();
    if (!parsed) {
      ignored++;
      emailRows.push({ message_id: mail.messageId, kind: "ignored", subject: mail.subject, received_at: receivedAt });
      continue;
    }

    const key = dedupeKey(parsed.source, parsed.position, parsed.company);
    const existing = byKey.get(key);
    let appId: number;

    if (!existing) {
      const { data, error } = await db
        .from("job_applications")
        .insert({
          position: parsed.position,
          company: parsed.company,
          source: parsed.source,
          status: parsed.status,
          // Email pembaruan tanpa konfirmasi sebelumnya: tanggal lamar tidak diketahui.
          applied_at: parsed.status === "applied" ? receivedAt : null,
          last_update_at: receivedAt,
          link: link ?? null,
          location: parsed.location ?? null,
          dedupe_key: key,
        })
        .select("id, status, applied_at, last_update_at, link")
        .single();
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      byKey.set(key, data as AppRow);
      appId = data.id;
      created++;
    } else {
      appId = existing.id;
      const patch: Partial<AppRow> = {};
      if (link && !existing.link) {
        patch.link = link;
        linked++;
      }
      if (parsed.status === "applied") {
        if (!existing.applied_at) patch.applied_at = receivedAt;
      } else if (
        !existing.last_update_at ||
        new Date(existing.last_update_at).getTime() <= new Date(receivedAt).getTime()
      ) {
        // Hanya email yang lebih baru dari pembaruan terakhir yang boleh mengubah status.
        patch.status = parsed.status;
        patch.last_update_at = receivedAt;
      }
      if (Object.keys(patch).length) {
        const { error } = await db.from("job_applications").update(patch).eq("id", appId);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        Object.assign(existing, patch);
        updated++;
      }
    }

    emailRows.push({
      message_id: mail.messageId,
      application_id: appId,
      kind: parsed.status,
      subject: mail.subject,
      received_at: receivedAt,
    });
  }

  if (emailRows.length) {
    const { error } = await db
      .from("job_application_emails")
      .upsert(emailRows, { onConflict: "message_id", ignoreDuplicates: true });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    matched: fetched.matched,
    processed: fetched.emails.filter((m) => !refetch.has(m.messageId)).length,
    created,
    updated,
    ignored,
    repaired: repaired.cleaned + repaired.merged,
    linked,
    // Masih ada email baru yang belum diambil di batch ini.
    hasMore,
    warnings,
  });
}
