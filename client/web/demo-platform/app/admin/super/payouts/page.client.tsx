"use client";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { SellerPayoutBoard } from "@/components/payouts/SellerPayoutBoard";

/**
 * Seller payouts live here and only here. Rider payouts keep their own tab
 * (`/admin/super/delivery/payouts`), so this board no longer mounts a second copy of
 * `DeliveryPayoutBoard` under the seller table.
 */
export default function SuperAdminManualPayouts() {
  return (
    <div className="space-y-4">
      <SuperHubTabs hub="payouts" />
      <PageHeader title="Seller Payouts" description="Mark seller payout cycles paid." />
      <SellerPayoutBoard scope="SUPER" />
    </div>
  );
}
