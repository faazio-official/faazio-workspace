"use client";

// Version History / Rollback drawer: the widget plane's published versions for this screen, plus the
// links to the two long-standing banner and history pages so no existing admin route is orphaned.

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { History, Loader2, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import {
  type SduiLayoutVersion,
  listSduiVersions,
  rollbackSduiLayout,
} from "@/lib/api/sduiLayouts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  districtId: string;
  onRolledBack: () => void;
}

export function VersionDrawer({ open, onOpenChange, districtId, onRolledBack }: Props) {
  const [versions, setVersions] = useState<SduiLayoutVersion[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const rows = await listSduiVersions({ vertical: "home", screen: "home", districtId });
      setVersions(rows);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not read versions");
      setVersions([]);
    } finally {
      setLoading(false);
    }
  }, [districtId]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const rollback = useCallback(
    async (versionId: string) => {
      setBusyId(versionId);
      try {
        await rollbackSduiLayout({ vertical: "home", screen: "home", districtId, versionId });
        toast.success("Rolled back the live hero layout");
        await load();
        onRolledBack();
      } catch (cause) {
        toast.error(cause instanceof Error ? cause.message : "Rollback failed");
      } finally {
        setBusyId(null);
      }
    },
    [districtId, load, onRolledBack],
  );

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-lg">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <History className="h-4 w-4" /> Hero & header versions
          </SheetTitle>
          <SheetDescription>
            Widget-plane versions for Home{districtId ? ` · ${districtId}` : " · all districts"}. Section
            rails publish separately from the toolbar&apos;s Publish Live.
          </SheetDescription>
        </SheetHeader>

        <div className="mt-4 space-y-3">
          <div className="flex flex-wrap gap-2 text-xs">
            <Button asChild variant="outline" size="sm">
              <Link href="/admin/super/banners">Banner builder</Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href="/admin/super/layouts">Layout history</Link>
            </Button>
          </div>

          {loading ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading versions…
            </p>
          ) : null}
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          {!loading && !error && versions.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No hero layout published yet for this scope.
            </p>
          ) : null}

          <ul className="space-y-2">
            {versions.map((version) => (
              <li key={version.id} className="rounded-md border p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 text-sm font-medium">
                      v{version.versionNum}
                      {version.isLive ? <Badge variant="secondary">live</Badge> : null}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {version.note || "No note"} · {new Date(version.publishedAt).toLocaleString()}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={version.isLive || busyId === version.id}
                    onClick={() => void rollback(version.id)}
                  >
                    {busyId === version.id ? (
                      <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                    ) : (
                      <RotateCcw className="mr-1 h-3 w-3" />
                    )}
                    Roll back
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </SheetContent>
    </Sheet>
  );
}
