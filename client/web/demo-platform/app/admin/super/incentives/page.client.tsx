"use client";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { IncentivesBoard } from "@/components/delivery/IncentivesBoard";

export default function SuperIncentivesPage() {
  return (
    <div className="space-y-4">
      <SuperHubTabs hub="riders" />
      <IncentivesBoard />
    </div>
  );
}
