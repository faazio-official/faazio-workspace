import { useEffect, useState, type ReactNode } from "react";
import { fetchPublicLegal, type PublicLegalDocument } from "@/lib/gateway-client";

export type PolicySection = {
  id: string;
  title: string;
  body: ReactNode;
};

/**
 * The live legal text Super Admin edits in the portal (`GET /public/legal/{slug}`, migration 0232).
 * Returns null while the request is in the air, on the server and when the gateway is unreachable —
 * every caller then keeps its own static copy, so the page is never blank or broken offline.
 */
export function useLiveLegalDocument(slug: string): PublicLegalDocument | null {
  const [doc, setDoc] = useState<PublicLegalDocument | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetchPublicLegal(slug)
      .then((row) => {
        if (!cancelled) setDoc(row);
      })
      .catch(() => {
        // SSR, offline, or a gateway without the route yet: the static copy stands.
      });
    return () => {
      cancelled = true;
    };
  }, [slug]);
  return doc;
}

/** Renders the live document when it arrives, and the static sections otherwise. */
export function LiveLegalSections({ slug, children }: { slug: string; children: ReactNode }) {
  const doc = useLiveLegalDocument(slug);
  if (!doc) return <>{children}</>;
  return (
    <div className="space-y-6">
      {doc.summary ? (
        <p className="text-[14px] italic leading-7 text-muted-foreground">{doc.summary}</p>
      ) : null}
      <div className="whitespace-pre-wrap text-[15px] leading-8 text-muted-foreground">
        {doc.bodyMd}
      </div>
      <p className="text-[12px] text-muted-foreground">
        Version v{doc.version} · updated {new Date(doc.updatedAt).toLocaleDateString("en-IN")}
      </p>
    </div>
  );
}

export function PolicyList({ items }: { items: ReactNode[] }) {
  return (
    <ul className="mt-3 list-disc space-y-2 pl-5 text-[14px] leading-7 text-muted-foreground">
      {items.map((item, index) => (
        <li key={index}>{item}</li>
      ))}
    </ul>
  );
}

export const LEGAL_EFFECTIVE_DATE = "28 October 2026";

/** Inline mail/phone link styling shared by every legal page. */
export const legalLinkClass = "font-medium text-brand-ink underline underline-offset-4";
