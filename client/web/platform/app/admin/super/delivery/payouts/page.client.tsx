"use client";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { DeliveryPayoutBoard } from "@/components/delivery/DeliveryPayoutBoard";

export default function SuperDeliveryPayouts() {
  return (
    <div className="space-y-4">
      <SuperHubTabs hub="payouts" />
      <DeliveryPayoutBoard scope="SUPER" />
    </div>
  );
}
