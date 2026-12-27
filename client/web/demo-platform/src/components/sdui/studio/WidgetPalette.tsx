"use client";

// Left pane of the Studio: the locked native widget palette. The card of the widget kind selected on
// the canvas stays highlighted with a "Selected" badge, so the operator can see at a glance which
// widget the inspector is editing. Adding a widget always appends a new section of that kind.

import { Plus } from "lucide-react";
import { cn } from "@/lib/utils";
import { WIDGET_PALETTE, type SectionKind } from "@/lib/sdui/studio";
import { WidgetThumbnail } from "./WidgetThumbnail";

export function WidgetPalette({
  activeKind,
  onAdd,
}: {
  /** `kind` of the section selected on the canvas, so its palette card stays marked. */
  activeKind: string | null;
  onAdd: (kind: SectionKind) => void;
}) {
  return (
    <div className="space-y-1.5">
      {WIDGET_PALETTE.map((widget) => {
        const active = widget.key === activeKind;
        return (
          <button
            key={widget.key}
            type="button"
            onClick={() => onAdd(widget.key)}
            title={widget.hint}
            aria-pressed={active}
            className={cn(
              "group relative w-full rounded-md border px-2 py-1.5 text-left text-xs transition",
              active
                ? "border-primary bg-primary/5 ring-2 ring-primary/20"
                : "border-dashed hover:border-primary hover:bg-muted",
            )}
          >
            {active ? (
              <span className="absolute right-1.5 top-1.5 rounded-full bg-primary px-1.5 py-px text-[9px] font-semibold uppercase tracking-wide text-primary-foreground">
                Selected
              </span>
            ) : null}
            <div className="mb-1.5 rounded-sm border border-border/70 bg-muted/40 px-1.5 py-1.5">
              <WidgetThumbnail spec={widget.wireframe} />
            </div>
            <span className="flex items-start gap-1.5">
              <Plus className="mt-0.5 h-3 w-3 shrink-0" />
              <span className="min-w-0">
                <span className="line-clamp-2 block break-words font-medium">{widget.label}</span>
                <span className="line-clamp-2 block break-words text-[10px] text-muted-foreground">
                  {widget.hint}
                </span>
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
