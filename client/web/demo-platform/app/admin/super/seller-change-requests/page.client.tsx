"use client";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { SellerChangeRequestsBoard } from "@/components/sellers/SellerChangeRequestsBoard";

export default function Page() {
  return (
    <div className="space-y-4">
      <SuperHubTabs hub="sellers" />
      <SellerChangeRequestsBoard />
    </div>
  );
}
