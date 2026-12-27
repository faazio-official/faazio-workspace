"use client";
import { useState } from "react";
import { Copy, Phone } from "lucide-react";
import type { DirectContactView } from "@/data/types";

interface Props {
  contact?: DirectContactView | undefined;
  peerLabel: string;
}

/** Seller console direct-call controls: native tel: link + copy (desktop/no-dialer devices). */
export function DirectCallActions({ contact, peerLabel }: Props) {
  const [copied, setCopied] = useState(false);
  if (!contact) return null;
  if (!contact.available || !contact.phone_e164) {
    return <p className="text-xs text-muted-foreground">{peerLabel} phone unavailable</p>;
  }
  const tel = contact.phone_e164;
  const display = contact.phone_display ?? tel;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(tel);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard permission denied: the tel: link and visible number remain usable.
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <a
        href={`tel:${tel}`}
        className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-semibold text-primary-foreground"
      >
        <Phone className="size-4" /> Call {peerLabel}
      </a>
      <button
        type="button"
        onClick={() => void copy()}
        className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-3 text-sm font-semibold"
      >
        <Copy className="size-4" /> {copied ? "Copied" : "Copy"}
      </button>
      <span className="text-xs text-muted-foreground">{display}</span>
    </div>
  );
}
