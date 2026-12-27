"use client";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { SectionCard } from "@/components/patterns/SectionCard";
import { ApprovalsConsole } from "@/components/admin/ApprovalsConsole";

export default function ApprovalsPageClient() {
  return (
    <div className="space-y-4">
      <SuperHubTabs hub="setup" />
      <PageHeader
        title="Approvals"
        description="Over-limit actions wait here for a second person; approving replays them."
      />
      <SectionCard>
        <ApprovalsConsole />
      </SectionCard>
    </div>
  );
}
