-- Tracker lamaran kerja (hanya admin). Diisi dari sinkron Gmail (email Jobstreet) atau manual.
create table if not exists public.job_applications (
  id integer generated always as identity primary key,
  position text not null,
  company text not null,
  source text not null default 'manual',      -- jobstreet | linkedin | manual | ...
  status text not null default 'applied',     -- applied | viewed | interview | offer | rejected | withdrawn
  applied_at timestamptz,
  last_update_at timestamptz,
  location text,
  link text,
  notes text,
  -- "sumber|posisi|perusahaan" (lowercase, spasi dirapikan), diisi dari app. Satu lamaran
  -- per kunci supaya sinkron ulang & email pembaruan menempel ke baris yang sama.
  dedupe_key text not null unique,
  created_at timestamptz not null default now()
);

-- Email yang sudah diproses (Message-ID) => sinkron idempotent + riwayat per lamaran.
create table if not exists public.job_application_emails (
  message_id text primary key,
  -- set null (bukan cascade): lamaran yang dihapus manual tidak muncul lagi saat sinkron ulang.
  application_id integer references public.job_applications(id) on delete set null,
  kind text not null,          -- applied | rejected | viewed | interview | ...
  subject text,
  received_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists job_application_emails_application_id_idx
  on public.job_application_emails(application_id);

-- RLS aktif tanpa policy publik: hanya secret key (route admin) yang bisa baca/tulis.
alter table public.job_applications enable row level security;
alter table public.job_application_emails enable row level security;
