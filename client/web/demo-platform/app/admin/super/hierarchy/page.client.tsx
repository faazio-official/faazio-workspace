"use client";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { HierarchyConsole } from "@/components/admin/HierarchyConsole";

export default function HierarchyPageClient() {
  return (
    <div className="space-y-4">
      <SuperHubTabs hub="setup" />
      <PageHeader title="Team & Access" description="Every admin tier in one roster." />
      <SectionCard>
        <HierarchyConsole scope="super" />
      </SectionCard>
    </div>
  );
}
