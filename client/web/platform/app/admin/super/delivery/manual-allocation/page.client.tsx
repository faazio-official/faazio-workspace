"use client";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { ManualAllocationBoard } from "@/components/delivery/ManualAllocationBoard";

export default function SuperManualAllocation() {
  return (
    <div className="space-y-4">
      <SuperHubTabs hub="orders" />
      <ManualAllocationBoard scope="SUPER" />
    </div>
  );
}
