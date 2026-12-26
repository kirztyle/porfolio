import { NextResponse } from "next/server";
import { isAuthenticated } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchJobEmails, gmailConfigured } from "@/lib/gmail";
import { dedupeKey, parseJobEmail } from "@/lib/jobEmail";
import { repairJobApplications, type JobApplication } from "@/lib/jobApplications";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Email per sinkron; sisanya diambil di klik berikutnya (menjaga di bawah batas waktu serverless). */
const BATCH = 150;
/** Sinkron pertama melihat ke belakang sejauh ini. */
const FIRST_SYNC_DAYS = 180;

export async function POST() {
  if (!(await isAuthenticated())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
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
    db.from("job_application_emails").select("message_id, received_at"),
    db.from("job_applications").select("id, dedupe_key, status, applied_at, last_update_at"),
  ]);
  if (seenErr || appErr) {
    return NextResponse.json(
      { error: (seenErr ?? appErr)!.message + " — sudah menjalankan migration 004?" },
      { status: 500 },
    );
  }

  const seen = new Set((seenRows ?? []).map((r) => r.message_id as string));
  // Lanjut dari email terakhir yang tercatat (mundur 2 hari untuk zona waktu / email telat).
  const latest = (seenRows ?? []).reduce<number>(
    (max, r) => Math.max(max, r.received_at ? new Date(r.received_at).getTime() : 0),
    0,
  );
  const since = latest
    ? new Date(latest - 2 * 86400_000)
    : new Date(Date.now() - FIRST_SYNC_DAYS * 86400_000);

  let fetched;
  try {
    fetched = await fetchJobEmails({ since, limit: BATCH, skip: (id) => seen.has(id) });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const auth = /auth|credential|login/i.test(msg);
    return NextResponse.json(
      {
        error: auth
          ? "Login Gmail gagal. Pastikan IMAP aktif dan GMAIL_APP_PASSWORD adalah App Password (bukan password akun)."
          : `Gagal membaca Gmail: ${msg}`,
      },
      { status: 502 },
    );
  }

  type AppRow = Pick<JobApplication, "id" | "status" | "applied_at" | "last_update_at">;
  const byKey = new Map<string, AppRow>(
    (appRows ?? []).map((r) => [r.dedupe_key as string, r as AppRow]),
  );

  let created = 0;
  let updated = 0;
  let ignored = 0;
  const emailRows: Record<string, unknown>[] = [];

  for (const mail of fetched.emails) {
    const parsed = parseJobEmail(mail);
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
          dedupe_key: key,
        })
        .select("id, status, applied_at, last_update_at")
        .single();
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      byKey.set(key, data as AppRow);
      appId = data.id;
      created++;
    } else {
      appId = existing.id;
      const patch: Partial<AppRow> = {};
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
    processed: fetched.emails.length,
    created,
    updated,
    ignored,
    repaired: repaired.cleaned + repaired.merged,
    // Masih ada email baru yang belum diambil di batch ini.
    hasMore: fetched.emails.length === BATCH,
  });
}
