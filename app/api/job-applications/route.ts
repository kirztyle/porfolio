import { NextRequest, NextResponse } from "next/server";
import { isAuthenticated } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { getJobApplications, parseJobApplicationBody } from "@/lib/jobApplications";

export const dynamic = "force-dynamic";

// Data privat: GET juga wajib login (beda dengan resource portfolio lain yang publik).
export async function GET() {
  if (!(await isAuthenticated())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return NextResponse.json(await getJobApplications());
}

export async function POST(req: NextRequest) {
  if (!(await isAuthenticated())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const parsed = parseJobApplicationBody(await req.json());
  if (typeof parsed === "string") {
    return NextResponse.json({ error: parsed }, { status: 400 });
  }
  const { data, error } = await createAdminClient()
    .from("job_applications")
    .insert({ ...parsed, applied_at: parsed.applied_at ?? new Date().toISOString() })
    .select()
    .single();
  if (error) {
    const msg = error.code === "23505" ? "Lamaran dengan posisi & perusahaan ini sudah ada" : error.message;
    return NextResponse.json({ error: msg }, { status: error.code === "23505" ? 409 : 500 });
  }
  return NextResponse.json(data);
}
