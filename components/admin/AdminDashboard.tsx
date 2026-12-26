"use client";

import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import ProfileForm from "./ProfileForm";
import ResourceEditor, { type Item } from "./ResourceEditor";
import ProjectDetailsEditor from "./ProjectDetailsEditor";
import JobTracker from "./JobTracker";
import type {
  Profile,
  Experience,
  Skill,
  Education,
  Project,
  Certificate,
} from "@/lib/data";
import type { JobApplication } from "@/lib/jobApplications";

const TABS = [
  { key: "profile", label: "Profil" },
  { key: "experience", label: "Pengalaman" },
  { key: "skills", label: "Skills" },
  { key: "education", label: "Pendidikan" },
  { key: "projects", label: "Projects" },
  { key: "certificates", label: "Sertifikat" },
  { key: "jobs", label: "Lamaran Kerja" },
] as const;

type TabKey = (typeof TABS)[number]["key"];

const TAB_STORAGE = "admin-tab";

function savedTab(): TabKey {
  try {
    const saved = localStorage.getItem(TAB_STORAGE);
    if (saved && TABS.some((t) => t.key === saved)) return saved as TabKey;
  } catch {}
  return "jobs";
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
}

export default function AdminDashboard({
  fontClassName,
  profile,
  experiences,
  skills,
  education,
  projects,
  certificates,
  jobApplications,
  lastSyncAt,
}: {
  fontClassName: string;
  profile: Profile | null;
  experiences: Experience[];
  skills: Skill[];
  education: Education[];
  projects: Project[];
  certificates: Certificate[];
  jobApplications: JobApplication[];
  lastSyncAt: string | null;
}) {
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  // Tema & tab tersimpan baru diketahui di browser; di server pakai default supaya hidrasi cocok.
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const [picked, setPicked] = useState<TabKey | null>(null);
  const [photoFailed, setPhotoFailed] = useState(false);
  const showPhoto = !!profile?.photo_url && !photoFailed;
  const tab: TabKey = picked ?? (mounted ? savedTab() : "jobs");

  function go(key: TabKey) {
    setPicked(key);
    try {
      localStorage.setItem(TAB_STORAGE, key);
    } catch {}
    window.scrollTo(0, 0);
  }

  const isDark = mounted && resolvedTheme === "dark";
  const name = profile?.name || "Admin";
  const heading: Record<Exclude<TabKey, "jobs">, [string, string]> = {
    profile: ["Profil", "Data diri yang tampil di halaman depan portfolio."],
    experience: ["Pengalaman", `${experiences.length} posisi kerja. Urutan di sini sama dengan di portfolio.`],
    skills: ["Skills", `${skills.length} kelompok keahlian.`],
    education: ["Pendidikan", "Riwayat pendidikan formal."],
    projects: ["Projects", "Project yang tampil di portfolio, beserta detail fitur dan tangkapan layarnya."],
    certificates: ["Sertifikat", `${certificates.length} sertifikat.`],
  };

  async function handleLogout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/admin/login");
    router.refresh();
  }

  return (
    <div className={`admin ${fontClassName}`}>
      <header className="adm-top">
        <div className="adm-who">
          {/* Foto (sering PNG transparan) tampil tanpa latar; inisial hanya jika foto tak ada/gagal. */}
          <div className={`adm-face${showPhoto ? " photo" : ""}`} aria-hidden="true">
            {showPhoto ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={profile!.photo_url!} alt="" onError={() => setPhotoFailed(true)} />
            ) : (
              initials(name)
            )}
          </div>
          <div>
            <b>{name}</b>
            <span>Kelola Portfolio</span>
          </div>
        </div>
        <button className="adm-btn plain" onClick={() => setTheme(isDark ? "light" : "dark")}>
          {mounted ? (isDark ? "Mode terang" : "Mode gelap") : "Tema"}
        </button>
        <a className="adm-btn plain site" href="/" target="_blank" rel="noopener">
          Lihat situs
        </a>
        <button className="adm-btn plain" onClick={handleLogout}>
          Keluar
        </button>
      </header>

      <div className="adm-shell">
        <nav className="adm-nav" aria-label="Bagian portfolio">
          {TABS.map((t) => (
            <button key={t.key} onClick={() => go(t.key)} aria-current={tab === t.key ? "page" : undefined}>
              {t.label}
            </button>
          ))}
        </nav>

        <main className="min-w-0">
          {tab !== "jobs" && (
            <>
              <h1 className="adm-h1">{heading[tab][0]}</h1>
              <p className="adm-lead">{heading[tab][1]}</p>
            </>
          )}

          {tab === "profile" && <ProfileForm initial={profile} />}

          {tab === "experience" && (
            <ResourceEditor
              endpoint="/api/experiences"
              initialItems={experiences}
              itemTitle={(i) => `${i.role} — ${i.company}`}
              itemSubtitle={(i) => [i.period_start, i.period_end].filter(Boolean).join(" — ")}
              emptyItem={{
                company: "",
                role: "",
                role_en: "",
                location: "",
                period_start: "",
                period_end: "",
                description: "",
                description_en: "",
              }}
              fields={[
                { key: "role", label: "Jabatan (ID)", type: "text" },
                { key: "role_en", label: "Role (EN)", type: "text", hint: "Opsional, fallback ke versi ID kalau kosong" },
                { key: "company", label: "Perusahaan", type: "text" },
                { key: "location", label: "Lokasi", type: "text" },
                { key: "period_start", label: "Mulai", type: "text", placeholder: "cth. Aug 2025" },
                { key: "period_end", label: "Selesai", type: "text", placeholder: "cth. Present (kosongkan jika masih berjalan)" },
                {
                  key: "description",
                  label: "Deskripsi Tugas (ID, bullet)",
                  type: "textarea",
                  hint: "Satu poin per baris — setiap baris akan tampil sebagai bullet.",
                },
                {
                  key: "description_en",
                  label: "Job Description (EN, bullet)",
                  type: "textarea",
                  hint: "Opsional. One point per line, fallback ke versi ID kalau kosong.",
                },
              ]}
            />
          )}

          {tab === "skills" && (
            <ResourceEditor
              endpoint="/api/skills"
              initialItems={skills}
              itemTitle={(i) => String(i.category ?? "")}
              itemSubtitle={(i) => String(i.items ?? "")}
              emptyItem={{ category: "", items: "" }}
              fields={[
                { key: "category", label: "Kategori", type: "text", placeholder: "cth. Programming & Development" },
                {
                  key: "items",
                  label: "Daftar Skill",
                  type: "textarea",
                  hint: "Pisahkan dengan koma, cth: React, Vue.js, Next.js",
                },
              ]}
            />
          )}

          {tab === "education" && (
            <ResourceEditor
              endpoint="/api/education"
              initialItems={education}
              itemTitle={(i) => String(i.school ?? "")}
              itemSubtitle={(i) => String(i.degree ?? "")}
              emptyItem={{ school: "", degree: "", location: "", period_start: "", period_end: "", meta: "" }}
              fields={[
                { key: "school", label: "Institusi", type: "text" },
                { key: "degree", label: "Jurusan / Gelar", type: "text" },
                { key: "location", label: "Lokasi", type: "text" },
                { key: "period_start", label: "Mulai", type: "text" },
                { key: "period_end", label: "Selesai", type: "text" },
                { key: "meta", label: "Info Tambahan (cth. GPA)", type: "text" },
              ]}
            />
          )}

          {tab === "projects" && (
            <ResourceEditor
              endpoint="/api/projects"
              initialItems={projects}
              itemTitle={(i) => String(i.title ?? "")}
              itemSubtitle={(i) => String(i.tags ?? "")}
              emptyItem={{
                title: "",
                title_en: "",
                description: "",
                description_en: "",
                tags: "",
                link: "",
                image_url: "",
                images: [],
                details: [],
              }}
              // image_url lama disembunyikan: galeri `images` menggantikannya. Project lama yang
              // hanya punya image_url otomatis masuk galeri saat dibuka, dan image_url disinkronkan
              // ke gambar pertama saat disimpan.
              prepareDraft={(i) => {
                const imgs = Array.isArray(i.images) ? (i.images as string[]) : [];
                return imgs.length === 0 && i.image_url ? { ...i, images: [String(i.image_url)] } : i;
              }}
              renderExtra={(item, patch) => (
                <ProjectDetailsEditor
                  projectId={Number(item.id)}
                  initial={(Array.isArray(item.details) ? item.details : []) as Item[]}
                  onChange={(details) => patch({ details })}
                />
              )}
              fields={[
                { key: "images", label: "Thumbnail Kartu Project", type: "gallery", hint: "Gambar pertama dipakai sebagai thumbnail di kartu project." },
                { key: "title", label: "Judul Project (ID)", type: "text" },
                { key: "title_en", label: "Project Title (EN)", type: "text", hint: "Opsional, fallback ke versi ID kalau kosong" },
                { key: "description", label: "Deskripsi (ID)", type: "textarea" },
                { key: "description_en", label: "Description (EN)", type: "textarea", hint: "Opsional, fallback ke versi ID kalau kosong" },
                { key: "tags", label: "Tags", type: "text", hint: "Pisahkan dengan koma" },
                { key: "link", label: "Link (opsional)", type: "text", placeholder: "https://..." },
                {
                  key: "experience_id",
                  label: "Pengalaman Terkait",
                  type: "select",
                  placeholder: "— Tidak terkait —",
                  hint: "Project akan ditautkan dari item pengalaman ini di halaman utama.",
                  options: experiences.map((e) => ({
                    value: String(e.id),
                    label: `${e.role} — ${e.company}`,
                  })),
                },
              ]}
            />
          )}

          {tab === "certificates" && (
            <ResourceEditor
              endpoint="/api/certificates"
              initialItems={certificates}
              itemTitle={(i) => String(i.title ?? "")}
              itemSubtitle={(i) => String(i.category ?? "")}
              emptyItem={{ title: "", category: "" }}
              fields={[
                { key: "title", label: "Nama Sertifikat", type: "text" },
                { key: "category", label: "Kategori", type: "text" },
              ]}
            />
          )}

          {tab === "jobs" && <JobTracker initialItems={jobApplications} lastSyncAt={lastSyncAt} />}
        </main>
      </div>
    </div>
  );
}
