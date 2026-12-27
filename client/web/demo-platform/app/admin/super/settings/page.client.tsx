"use client";
import Link from "next/link";
import { SlidersHorizontal } from "lucide-react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { AccountSecurity } from "@/components/account/AccountSecurity";
import { ThemeSegmentedControl } from "@/components/layout/ThemeToggle";
import { Label } from "@/components/ui/label";

function PlatformSettings() {
  return (
    <div className="space-y-4">
      <SuperHubTabs hub="setup" />

      <PageHeader title="Settings" description="Account security and this browser's theme." />

      <AccountSecurity embedded />

      <SectionCard title="Appearance">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex size-8 items-center justify-center rounded-lg bg-secondary text-primary">
              <SlidersHorizontal className="size-4" aria-hidden />
            </span>
            <Label>Theme</Label>
          </div>
          <ThemeSegmentedControl />
        </div>
      </SectionCard>

      <Link
        href="/admin/super/app-config"
        className="focus-ringed flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 transition-colors hover:bg-secondary/60"
      >
        <span className="flex min-w-0 items-center gap-2 text-[13px] font-medium">
          <SlidersHorizontal className="size-4 shrink-0 text-primary" aria-hidden />
          App Config
        </span>
        <span className="text-[12px] text-muted-foreground">Platform values →</span>
      </Link>
    </div>
  );
}

export default PlatformSettings;
