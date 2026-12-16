"use client";
// Seller-owned storefront menu sections ("Starters", "Biryani & Combos") — directory.store_menu_sections
// (0234). Independent of the platform taxonomy headers; dishes link to a section by id.
import { useState } from "react";
import { Loader2, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { deleteMenuSection, saveMenuSection, type StoreMenuSectionDto } from "@/lib/api";
import { tamilFieldError } from "@/lib/tamil";

interface Props {
  venueId: string;
  sections: StoreMenuSectionDto[];
  onChanged: () => void;
}

export function StoreSectionsEditor({ venueId, sections, onChanged }: Props) {
  const [name, setName] = useState("");
  const [nameTa, setNameTa] = useState("");
  const [busy, setBusy] = useState(false);

  async function add() {
    if (!venueId) {
      toast.error("Pick a shop first.");
      return;
    }
    const taError = tamilFieldError(nameTa, 80, "Tamil section name");
    if (taError) {
      toast.error(taError);
      return;
    }
    setBusy(true);
    try {
      await saveMenuSection(venueId, { sectionId: "", name, nameTa, sortOrder: sections.length, isActive: true });
      setName("");
      setNameTa("");
      onChanged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save the section.");
    } finally {
      setBusy(false);
    }
  }

  async function toggle(section: StoreMenuSectionDto) {
    try {
      await saveMenuSection(venueId, { ...section, isActive: !section.isActive });
      onChanged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update the section.");
    }
  }

  async function remove(section: StoreMenuSectionDto) {
    try {
      await deleteMenuSection(venueId, section.sectionId);
      onChanged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not delete the section.");
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 rounded-xl border border-border bg-card p-2">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Section name (e.g. Starters)"
          maxLength={80}
          className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 py-2 text-sm outline-none focus:border-info"
        />
        <input
          lang="ta"
          value={nameTa}
          onChange={(e) => setNameTa(e.target.value)}
          placeholder="தமிழ் (optional)"
          maxLength={80}
          className="hidden w-36 rounded-lg border border-border bg-background px-2.5 py-2 text-sm outline-none focus:border-info sm:block"
        />
        <button
          type="button"
          onClick={add}
          disabled={busy || !name.trim()}
          className="inline-flex items-center gap-1 rounded-xl bg-foreground px-3 py-2 text-xs font-semibold text-background disabled:opacity-40"
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
          Add
        </button>
      </div>

      {sections.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
          No sections yet — add one above, then file dishes under it.
        </p>
      ) : (
        <ul className="space-y-1.5">
          {sections.map((s) => (
            <li
              key={s.sectionId}
              className="flex items-center gap-2 rounded-xl border border-border bg-card px-3 py-2"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{s.name}</span>
                {s.nameTa ? (
                  <span lang="ta" className="block truncate text-[11px] text-muted-foreground">
                    {s.nameTa}
                  </span>
                ) : null}
              </span>
              <button
                type="button"
                onClick={() => toggle(s)}
                className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                  s.isActive ? "bg-success-soft text-success" : "bg-muted text-muted-foreground"
                }`}
              >
                {s.isActive ? "Live" : "Hidden"}
              </button>
              <button
                type="button"
                aria-label={`Delete ${s.name}`}
                onClick={() => remove(s)}
                className="rounded-lg p-1 text-muted-foreground hover:bg-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
