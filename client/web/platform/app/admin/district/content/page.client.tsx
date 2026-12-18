"use client";
import { LayoutGrid } from "lucide-react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";

/**
 * District content board. The backend has no district content route yet (the SDUI control plane
 * is Super Admin's), so this board says so plainly instead of pretending to save: no fake
 * "Published" toast, and no permission is needed to open it.
 */
function StateContent() {
  return (
    <div className="space-y-4">
      <PageHeader
        title="Content"
        description="District banners and home rails."
      />

      <SectionCard title="Coming soon">
        <div className="flex flex-col items-center gap-2 px-2 py-10 text-center">
          <LayoutGrid className="size-6 text-muted-foreground" aria-hidden />
          <p className="text-[13.5px] font-medium">Content editing is on its way</p>
          <p className="max-w-md text-[12.5px] text-muted-foreground">
            Banners and district home rails are still published from the Super Admin app layout
            board. Nothing on this page saves yet — when the district content route ships, your
            banners and rails will be editable here.
          </p>
        </div>
      </SectionCard>
    </div>
  );
}

export default function Page() {
  return <StateContent />;
}
