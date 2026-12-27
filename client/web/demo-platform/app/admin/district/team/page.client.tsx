"use client";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { HierarchyConsole } from "@/components/admin/HierarchyConsole";

export default function DistrictTeamPageClient() {
  return (
    <>
      <PageHeader
        title="Team & Access"
        description="Your district assistants and zonal admins, in one place."
      />
      <SectionCard>
        <HierarchyConsole scope="district" />
      </SectionCard>
    </>
  );
}
