"use client";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { HierarchyConsole } from "@/components/admin/HierarchyConsole";

/**
 * District Admins board. This used to be a second, hand-rolled roster (636 lines) sitting beside
 * the Team & Access console and editing the same admins through a different API. It is now the
 * one shared board, opened on the District Admin tier chip, so both routes render the same rows
 * from the same endpoint. The old deep links (?email=&role=…&district=) still resolve: the
 * console reads those params into its tier filter and search.
 */
export default function DistrictAdminsPageClient() {
  return (
    <div className="space-y-4">
      <SuperHubTabs hub="setup" />
      <PageHeader
        title="District Admins"
        description="One admin, one district, the apps you grant."
      />
      <SectionCard>
        <HierarchyConsole scope="super" defaultRole="DISTRICT_ADMIN" />
      </SectionCard>
    </div>
  );
}
