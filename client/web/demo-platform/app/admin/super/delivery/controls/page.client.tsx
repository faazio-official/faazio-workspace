"use client";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { DeliveryControlsBoard } from "@/components/delivery/DeliveryControlsBoard";

export default function SuperDeliveryControls() {
  return (
    <div className="space-y-4">
      <SuperHubTabs hub="riders" />
      <DeliveryControlsBoard />
    </div>
  );
}
