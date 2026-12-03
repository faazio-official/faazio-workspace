"use client";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { HierarchyConsole } from "@/components/admin/HierarchyConsole";

export default function HierarchyPageClient() {
  return (
    <>
      <PageHeader
        title="Hierarchy"
        description="Delegate part of the console with a named permission set, an optional expiry and a district scope. The owner account is never delegable."
      />
      <SectionCard>
        <HierarchyConsole scope="super" />
      </SectionCard>
    </>
  );
}
