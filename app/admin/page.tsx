import { Plus_Jakarta_Sans } from "next/font/google";
import { getPortfolioData } from "@/lib/data";
import { getJobApplications, getLastSyncAt } from "@/lib/jobApplications";
import AdminDashboard from "@/components/admin/AdminDashboard";
import "./admin.css";

export const dynamic = "force-dynamic";

const jakarta = Plus_Jakarta_Sans({ subsets: ["latin"], variable: "--font-jakarta" });

export default async function AdminPage() {
  const [
    { profile, experiences, skills, education, projects, certificates },
    jobApplications,
    lastSyncAt,
  ] = await Promise.all([getPortfolioData(), getJobApplications(), getLastSyncAt()]);

  return (
    <AdminDashboard
      fontClassName={jakarta.variable}
      profile={profile}
      experiences={experiences}
      skills={skills}
      education={education}
      projects={projects}
      certificates={certificates}
      jobApplications={jobApplications}
      lastSyncAt={lastSyncAt}
    />
  );
}
