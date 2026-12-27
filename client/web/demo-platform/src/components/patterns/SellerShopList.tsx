"use client";
import { SellerShopCard } from "@/components/patterns/SellerShopCard";
import type { KycDocument, SellerDocumentRequest, SellerVendorRecord } from "@/data/types";
import { licenceDocType } from "@/lib/sellerLicence";

/**
 * Every shop on a seller account with its photos and licence, plus the two re-upload asks a reviewer can
 * send for that shop. Shared by the district review page and the super-admin ledger page so both surfaces
 * read the same documents and send the same store-scoped requests.
 */
export function SellerShopList({
  vendors,
  requests,
  busy,
  isInquiry,
  onRequestDoc,
  onSaveFee,
  onSaveLicence,
}: {
  vendors: SellerVendorRecord[];
  requests: SellerDocumentRequest[];
  busy: boolean;
  isInquiry: boolean;
  onRequestDoc: (docType: KycDocument["docType"], storeId?: string) => Promise<void>;
  onSaveFee: (storeId: string, pct: number) => Promise<void>;
  /** 0207: correct a shop's FSSAI number + certificate (an admin acts for the seller here). */
  onSaveLicence?:
    | ((
        storeId: string,
        licence: { number: string; fileKey: string; assetId: string },
      ) => Promise<void>)
    | undefined;
}) {
  if (vendors.length === 0) {
    return <p className="text-[13px] text-muted-foreground">No shop attached to this account yet.</p>;
  }
  return (
    <>
      {vendors.map((vendor) => {
        // A licence ask is per shop: it is pending for this shop while an open request carries the shop's
        // own licence class, either named for this shop or (older asks) for no shop at all.
        const pending = (docType: KycDocument["docType"]) =>
          requests.some(
            (r) =>
              r.status === "PENDING" &&
              r.docType === docType &&
              (!r.storeId || r.storeId === vendor.storeId),
          );
        return (
          <SellerShopCard
            key={vendor.storeId}
            vendor={vendor}
            busy={busy}
            isInquiry={isInquiry}
            pendingLicenceRequest={pending(licenceDocType(vendor.app))}
            pendingPhotoRequest={pending("SHOP_PHOTO")}
            onRequestLicence={() => onRequestDoc(licenceDocType(vendor.app), vendor.storeId)}
            onRequestPhotos={() => onRequestDoc("SHOP_PHOTO", vendor.storeId)}
            onSave={(pct) => onSaveFee(vendor.storeId, pct)}
            onSaveLicence={
              onSaveLicence ? (licence) => onSaveLicence(vendor.storeId, licence) : undefined
            }
          />
        );
      })}
    </>
  );
}
