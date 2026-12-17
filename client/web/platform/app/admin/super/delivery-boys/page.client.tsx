"use client";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { DeliveryReviewBoard } from "@/components/delivery/DeliveryReviewBoard";

export default function SuperDeliveryBoys() {
  return (
    <div className="space-y-4">
      <SuperHubTabs hub="riders" />
      <DeliveryReviewBoard scope="SUPER" />
    </div>
  );
}
