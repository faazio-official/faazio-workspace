"use client";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { DeliveryMoneyOps } from "@/components/delivery/DeliveryMoneyOps";
import { DeliveryPayoutBoard } from "@/components/delivery/DeliveryPayoutBoard";

export default function SuperDeliveryPayouts() {
  return (
    <div className="space-y-4">
      <SuperHubTabs hub="payouts" />
      <DeliveryMoneyOps scope="SUPER" />
      <DeliveryPayoutBoard scope="SUPER" />
    </div>
  );
}
