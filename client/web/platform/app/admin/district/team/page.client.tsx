"use client";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { HierarchyConsole } from "@/components/admin/HierarchyConsole";

export default function DistrictTeamPageClient() {
  return (
    <>
      <PageHeader
        title="Team"
        description="Share the district console with sub-admins. You choose their permissions, their district and whether their access expires."
      />
      <SectionCard>
        <HierarchyConsole scope="district" />
      </SectionCard>
    </>
  );
}
