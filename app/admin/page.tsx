import { getPortfolioData } from "@/lib/data";
import { getJobApplications } from "@/lib/jobApplications";
import AdminDashboard from "@/components/admin/AdminDashboard";

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  const [{ profile, experiences, skills, education, projects, certificates }, jobApplications] =
    await Promise.all([getPortfolioData(), getJobApplications()]);

  return (
    <AdminDashboard
      profile={profile}
      experiences={experiences}
      skills={skills}
      education={education}
      projects={projects}
      certificates={certificates}
      jobApplications={jobApplications}
    />
  );
}
