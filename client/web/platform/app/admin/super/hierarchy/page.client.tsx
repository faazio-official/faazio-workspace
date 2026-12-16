"use client";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { HierarchyConsole } from "@/components/admin/HierarchyConsole";

export default function HierarchyPageClient() {
  return (
    <>
      <PageHeader
        title="Team & Access"
        description="Every admin tier in one roster: delegate a scope, a vertical and a permission set."
      />
      <SectionCard>
        <HierarchyConsole scope="super" />
      </SectionCard>
    </>
  );
}
