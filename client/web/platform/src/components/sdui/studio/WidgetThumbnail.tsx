"use client";

// Palette thumbnail: a neutral wireframe of the exact shape a widget takes inside the 375px canvas.
// It draws counts and ratios only (from `WireframeSpec` in lib/sdui/studio.ts) — never sample data —
// so the palette can never imply products that are not in the section.

import type { WireframeSpec } from "@/lib/sdui/studio";

const CELL = "rounded-[2px] bg-muted-foreground/25";
const PANE = "rounded-[3px] border border-border bg-background";
const LINE = "rounded-full bg-muted-foreground/30";

function Row({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <div className={`flex items-stretch gap-1 ${className}`}>{children}</div>;
}

export function WidgetThumbnail({ spec }: { spec: WireframeSpec }) {
  switch (spec.glyph) {
    case "hero":
      return (
        <div className="w-full">
          <div
            className={`${PANE} relative w-full`}
            style={{ aspectRatio: `${spec.ratio[0]} / ${spec.ratio[1]}` }}
          >
            <div className="absolute inset-x-2 bottom-1.5 flex items-center gap-1">
              {Array.from({ length: spec.dots }, (_, i) => (
                <span
                  key={i}
                  className={`h-1 w-1 rounded-full ${i === 0 ? "bg-foreground/70" : "bg-muted-foreground/40"}`}
                />
              ))}
            </div>
          </div>
        </div>
      );

    case "rail":
      return (
        <Row className="w-full overflow-hidden">
          {Array.from({ length: spec.cards }, (_, i) => (
            <div key={i} className="min-w-0 flex-1">
              <div className={`${PANE} aspect-square w-full`} />
              <div className={`${LINE} mt-1 h-1 w-4/5`} />
              <div className={`${LINE} mt-0.5 h-1 w-1/2`} />
            </div>
          ))}
          {/* The .15 peek: the next card's edge, exactly what 3.15 cards show. */}
          <div className="min-w-0 flex-[0.15]">
            <div className={`${PANE} aspect-square w-full`} />
            <div className={`${LINE} mt-1 h-1 w-2/3`} />
          </div>
        </Row>
      );

    case "grid":
      return (
        <div className="w-full space-y-1">
          {Array.from({ length: spec.rows }, (_, row) => (
            <div
              key={row}
              className="grid gap-1"
              style={{ gridTemplateColumns: `repeat(${spec.columns}, minmax(0, 1fr))` }}
            >
              {Array.from({ length: spec.columns }, (_, col) => (
                <div key={col}>
                  <div className={`${PANE} aspect-square w-full`} />
                  <div className={`${LINE} mt-1 h-1 w-4/5`} />
                </div>
              ))}
            </div>
          ))}
        </div>
      );

    case "chips":
      return (
        <div className="w-full space-y-1">
          <Row>
            {Array.from({ length: spec.pills }, (_, i) => (
              <span
                key={i}
                className={`h-2 w-5 rounded-full ${i === 0 ? "bg-foreground/60" : "bg-muted-foreground/25"}`}
              />
            ))}
          </Row>
          <div
            className="grid gap-1"
            style={{ gridTemplateColumns: `repeat(${spec.columns}, minmax(0, 1fr))` }}
          >
            {Array.from({ length: spec.columns * spec.rows }, (_, i) => (
              <div key={i}>
                <div className={`${PANE} aspect-square w-full`} />
                <div className={`${LINE} mt-1 h-1 w-3/4`} />
              </div>
            ))}
          </div>
        </div>
      );

    case "store":
      return (
        <Row className="w-full overflow-hidden">
          {Array.from({ length: spec.cards }, (_, i) => (
            <div key={i} className={`${PANE} min-w-0 flex-[0.62] p-0.5`}>
              <div
                className={`${CELL} w-full`}
                style={{ aspectRatio: `${spec.ratio[0]} / ${spec.ratio[1]}` }}
              />
              {spec.footer ? (
                <div className="mt-0.5 flex items-center justify-between gap-1">
                  <span className={`${LINE} h-1 w-2/3`} />
                  <span className="h-1.5 w-3 rounded-full bg-muted-foreground/40" />
                </div>
              ) : null}
            </div>
          ))}
        </Row>
      );

    case "shelves":
      return (
        <div className="w-full space-y-1">
          {Array.from({ length: spec.shelves }, (_, shelf) => (
            <Row key={shelf}>
              {Array.from({ length: spec.cells }, (_, cell) => (
                <div key={cell} className="min-w-0 flex-1">
                  <div className={`${PANE} aspect-[3/4] w-full`} />
                </div>
              ))}
            </Row>
          ))}
        </div>
      );

    case "geo":
      return (
        <div className="w-full space-y-1">
          <Row className="items-center">
            <span className="h-2 w-2 rounded-full bg-foreground/60" />
            {Array.from({ length: spec.pills }, (_, i) => (
              <span key={i} className={`${LINE} h-1.5 w-6`} />
            ))}
          </Row>
          <Row className="overflow-hidden">
            {Array.from({ length: spec.cards }, (_, i) => (
              <div key={i} className="min-w-0 flex-1">
                <div className={`${PANE} aspect-square w-full`} />
              </div>
            ))}
            <div className="min-w-0 flex-[0.15]">
              <div className={`${PANE} aspect-square w-full`} />
            </div>
          </Row>
        </div>
      );

    case "pair":
      return (
        <div className="w-full space-y-1">
          {Array.from({ length: spec.bars }, (_, i) => (
            <div
              key={i}
              className={`${PANE} flex h-4 items-center justify-between px-1.5`}
              style={{ opacity: i === 0 ? 1 : 0.75 }}
            >
              <span className={`${LINE} h-1 w-10`} />
              <span className="h-2 w-6 rounded-full bg-foreground/60" />
            </div>
          ))}
        </div>
      );
  }
}
