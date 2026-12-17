"use client";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { FeeChangeRequestsBoard } from "@/components/sellers/FeeChangeRequestsBoard";

export default function Page() {
  return (
    <div className="space-y-4">
      <SuperHubTabs hub="sellers" />
      <FeeChangeRequestsBoard scope="global" />
    </div>
  );
}
