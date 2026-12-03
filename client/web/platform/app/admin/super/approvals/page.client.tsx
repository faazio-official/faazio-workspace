"use client";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { ApprovalsConsole } from "@/components/admin/ApprovalsConsole";

export default function ApprovalsPageClient() {
  return (
    <>
      <PageHeader
        title="Approvals"
        description="Actions over a delegated admin's limit wait here for a second person. Approving replays the request on the gateway."
      />
      <SectionCard>
        <ApprovalsConsole />
      </SectionCard>
    </>
  );
}
