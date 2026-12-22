"use client";
import { DeliveryMoneyOps } from "@/components/delivery/DeliveryMoneyOps";
import { DeliveryPayoutBoard } from "@/components/delivery/DeliveryPayoutBoard";

export default function DistrictDeliveryPayouts() {
  return (
    <div className="space-y-4">
      <DeliveryMoneyOps scope="DISTRICT" />
      <DeliveryPayoutBoard scope="DISTRICT" />
    </div>
  );
}
