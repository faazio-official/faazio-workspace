"use client";
// Stock lives on the unified Shop screen now: dish availability for a Food shop, pack-level stock
// for Mart/Pharmacy. This route only survives so old deep links (a notification pointing at
// /seller/inventory?tab=addons) land on the right catalog instead of a duplicate screen.
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useSellerScope } from "@/lib/api/hooks";

function SellerInventoryRedirect() {
  const router = useRouter();
  const { activeStore, loading } = useSellerScope();

  useEffect(() => {
    if (loading) return;
    router.replace(activeStore?.sector === "FOOD" ? "/seller/menus" : "/seller/products");
  }, [activeStore?.sector, loading, router]);

  return null;
}

export default SellerInventoryRedirect;
