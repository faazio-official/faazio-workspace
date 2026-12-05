"use client";
import { Button } from "@/components/ui/button";
import { ComponentHelp } from "@/components/patterns/ComponentHelp";
import { StatusPill } from "@/components/patterns/Pills";
import type { KycDocument, SellerDetail } from "@/data/types";

/**
 * The account-level KYC files that sit beside the PAN, licence and passbook — with a preview, a verify
 * action and a re-upload request per document. Shared by the district review page and the super-admin
 * ledger page so a document can be inspected and chased from either console.
 */
export function SellerDocumentsOnFile({
  seller,
  docs,
  isInquiry,
  revealed,
  busy,
  pendingDocRequests,
  missingDocTypes,
  onVerify,
  onOpen,
  onRequest,
}: {
  seller: SellerDetail;
  docs: KycDocument[];
  isInquiry: boolean;
  revealed: boolean;
  busy: boolean;
  pendingDocRequests: Set<KycDocument["docType"]>;
  missingDocTypes: KycDocument["docType"][];
  onVerify: (doc: KycDocument) => void;
  onOpen: (doc: KycDocument) => void;
  onRequest: (docType: KycDocument["docType"]) => void;
}) {
  if (isInquiry) {
    return (
      <p className="text-[13px] text-muted-foreground">
        An enquiry has no KYC documents. They are uploaded by the merchant in the app.
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-1.5">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Documents on file
        </p>
        <ComponentHelp id="doc-row" label="About KYC documents" />
      </div>
      <p className="text-[12px] text-muted-foreground">
        Passbook is mandatory; FSSAI, shop-registration and drug licences are verified during review.
      </p>
      {docs.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">No documents uploaded yet.</p>
      ) : (
        <ul className="space-y-2">
          {docs.map((doc) => (
            <li
              key={doc.kycId}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2"
            >
              <div>
                <p className="text-[13px] font-medium">{doc.docType.replace(/_/g, " ")}</p>
                <p className="num text-[11px] text-muted-foreground">
                  {revealed
                    ? (doc.assetId ?? doc.fileKey ?? doc.fileUrl ?? "No file reference")
                    : doc.assetId
                      ? `…${doc.assetId.slice(-6)}`
                      : "file on record"}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <StatusPill status={doc.verified ? "VERIFIED" : "PENDING"} />
                <Button size="sm" variant="outline" onClick={() => onOpen(doc)}>
                  View
                </Button>
                {!doc.verified ? (
                  <Button size="sm" disabled={busy} onClick={() => onVerify(doc)}>
                    Verify
                  </Button>
                ) : null}
                <RequestDocButton
                  busy={busy}
                  requested={pendingDocRequests.has(doc.docType)}
                  onRequest={() => onRequest(doc.docType)}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
      {missingDocTypes.length > 0 ? (
        <div>
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            Request a missing document
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            {missingDocTypes.map((docType) => (
              <div
                key={docType}
                className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-2"
              >
                <span className="text-[13px] font-medium">{docType.replace(/_/g, " ")}</span>
                <RequestDocButton
                  busy={busy}
                  requested={pendingDocRequests.has(docType)}
                  onRequest={() => onRequest(docType)}
                />
              </div>
            ))}
          </div>
        </div>
      ) : null}
      {seller.inquiryAssignedTo ? (
        <p className="text-[12px] text-muted-foreground">
          Enquiry owner:{" "}
          <span className="font-medium text-foreground">{seller.inquiryAssignedTo}</span>
        </p>
      ) : null}
    </div>
  );
}

function RequestDocButton({
  busy,
  requested,
  onRequest,
}: {
  busy: boolean;
  requested: boolean;
  onRequest: () => void;
}) {
  if (requested) {
    return <span className="text-[11px] font-medium text-muted-foreground">Requested</span>;
  }
  return (
    <Button size="sm" variant="outline" disabled={busy} onClick={onRequest}>
      Request
    </Button>
  );
}
