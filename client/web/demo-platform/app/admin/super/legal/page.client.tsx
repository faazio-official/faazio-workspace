"use client";
// Super Admin → Legal & policies (0232). The five legal documents are seeded rows in
// admins.legal_documents: this page views them and updates their text, which bumps the version and
// re-opens signing for every seller. There is deliberately no create and no delete — a document's
// slug is what a recorded acceptance points at.
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { FileText, Pencil, Save } from "lucide-react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatDateTime } from "@/lib/format";
import { listAdminLegal, updateAdminLegal } from "@/lib/api";
import type { LegalDocument } from "@/data/types";

const AUDIENCE_LABEL: Record<LegalDocument["audience"], string> = {
  SELLER: "Seller",
  CUSTOMER: "Customer",
  ALL: "Seller & Customer",
};

export default function LegalDocumentsPage() {
  const [docs, setDocs] = useState<LegalDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<LegalDocument | null>(null);
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [bodyMd, setBodyMd] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setDocs(await listAdminLegal());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the legal documents.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function openEditor(doc: LegalDocument) {
    setSelected(doc);
    setTitle(doc.title);
    setSummary(doc.summary);
    setBodyMd(doc.bodyMd);
  }

  async function save() {
    if (!selected) return;
    if (!title.trim() || !bodyMd.trim()) {
      toast.error("A title and the document text are required.");
      return;
    }
    setBusy(true);
    try {
      const updated = await updateAdminLegal(selected.slug, {
        title: title.trim(),
        summary: summary.trim(),
        bodyMd: bodyMd.trim(),
      });
      toast.success(`${updated.title} saved as v${updated.version}`, {
        description: "Every seller and customer page now serves this version.",
      });
      setSelected(updated);
      await load();
    } catch (err) {
      toast.error("Could not save the document", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <SuperHubTabs hub="setup" />

      <PageHeader
        title="Legal"
        description="Saving a document bumps its version; older acceptances must sign again."
      />

      <SectionCard title="Documents" bodyClassName="p-0">
        <DataShell
          loading={loading}
          error={error ?? undefined}
          isEmpty={docs.length === 0}
          empty={
            <EmptyState
              title="No legal documents"
              description="The migration seeds the five documents; run it to populate this page."
            />
          }
        >
          <div className="divide-y divide-border">
            {docs.map((doc) => (
              <div key={doc.slug} className="flex items-start gap-3 px-4 py-3">
                <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground">
                  <FileText className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-1.5 text-sm font-semibold">
                    {doc.title}
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-bold uppercase text-muted-foreground">
                      {AUDIENCE_LABEL[doc.audience] ?? doc.audience}
                    </span>
                    <span className="rounded bg-brand-soft px-1.5 py-0.5 text-[10px] font-bold text-brand">
                      v{doc.version}
                    </span>
                  </p>
                  <p className="break-words text-[12px] text-muted-foreground">{doc.summary || doc.slug}</p>
                  <p className="num mt-1 text-[11px] text-muted-foreground">
                    Last updated {doc.updatedAt ? formatDateTime(doc.updatedAt) : "—"}
                    {doc.updatedBy ? ` · by ${doc.updatedBy}` : ""}
                  </p>
                </div>
                <Button size="sm" variant="outline" className="gap-1.5" onClick={() => openEditor(doc)}>
                  <Pencil className="size-3.5" /> View / Edit
                </Button>
              </div>
            ))}
          </div>
        </DataShell>
      </SectionCard>

      {selected ? (
        <SectionCard
          title={`Edit ${selected.title}`}
          description={`Slug ${selected.slug} · audience ${AUDIENCE_LABEL[selected.audience] ?? selected.audience} · current version v${selected.version}`}
          actions={
            <Button size="sm" className="gap-2" disabled={busy} onClick={() => void save()}>
              <Save className="size-3.5" /> {busy ? "Saving…" : "Save changes"}
            </Button>
          }
        >
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="legal-title">Title</Label>
                <Input id="legal-title" value={title} onChange={(e) => setTitle(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="legal-summary">Summary</Label>
                <Input id="legal-summary" value={summary} onChange={(e) => setSummary(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="legal-body">Document content (Markdown / Plain Text)</Label>
                <Textarea
                  id="legal-body"
                  value={bodyMd}
                  onChange={(e) => setBodyMd(e.target.value)}
                  className="min-h-[420px] font-mono text-[12px]"
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Live preview</Label>
              <div className="max-h-[520px] overflow-y-auto rounded-xl border border-border bg-muted/40 p-4 text-[13px] leading-6">
                <p className="text-sm font-bold">{title || selected.title}</p>
                {summary ? <p className="mt-1 text-xs italic text-muted-foreground">{summary}</p> : null}
                <div className="mt-3 whitespace-pre-wrap break-words">{bodyMd}</div>
              </div>
            </div>
          </div>
        </SectionCard>
      ) : null}
    </div>
  );
}
