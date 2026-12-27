"use client";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatusPill } from "@/components/patterns/Pills";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { remoteConfigured } from "@/lib/config";
import {
  createDeliveryBlackmark,
  createDeliveryIncentiveRule,
  listDeliveryBlackmarks,
  listDeliveryIncentiveRules,
  listDeliveryRiders,
  revokeDeliveryBlackmark,
  updateDeliveryIncentiveRule,
  updateDeliveryRiderControls,
  type DeliveryBlackmark,
  type DeliveryBlackmarkReason,
  type DeliveryIncentiveMetric,
  type DeliveryIncentiveRule,
  type DeliveryRider,
} from "@/lib/api/delivery";

const REASONS: { key: DeliveryBlackmarkReason; label: string }[] = [
  { key: "ADMIN", label: "Admin action" },
  { key: "DELAY", label: "Delay" },
  { key: "FACE_MISMATCH", label: "Face mismatch" },
  { key: "OVERRIDE_ABUSE", label: "Override abuse" },
];

const METRICS: { key: DeliveryIncentiveMetric; label: string }[] = [
  { key: "DAILY_ORDERS", label: "Daily orders" },
  { key: "WEEKLY_ORDERS", label: "Weekly orders" },
  { key: "REFERRALS", label: "Referrals" },
];

const NEXT_24H = () => new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

export function DeliveryControlsBoard() {
  const [riders, setRiders] = useState<DeliveryRider[]>([]);
  const [blackmarks, setBlackmarks] = useState<DeliveryBlackmark[]>([]);
  const [rules, setRules] = useState<DeliveryIncentiveRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [markRider, setMarkRider] = useState("");
  const [markReason, setMarkReason] = useState<DeliveryBlackmarkReason>("ADMIN");
  const [markNote, setMarkNote] = useState("");

  const [ruleTitle, setRuleTitle] = useState("");
  const [ruleZoneId, setRuleZoneId] = useState("");
  const [ruleMetric, setRuleMetric] = useState<DeliveryIncentiveMetric>("DAILY_ORDERS");
  const [ruleThreshold, setRuleThreshold] = useState("5");
  const [ruleBonus, setRuleBonus] = useState("40");

  const load = useCallback(async () => {
    if (!remoteConfigured()) {
      setRiders([]);
      setBlackmarks([]);
      setRules([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [rs, bm, ir] = await Promise.all([
        listDeliveryRiders({ status: "ACTIVE" }),
        listDeliveryBlackmarks(),
        listDeliveryIncentiveRules(),
      ]);
      setRiders(rs);
      setBlackmarks(bm.blackmarks ?? []);
      setRules(ir.rules ?? []);
      setMarkRider((prev) => prev || rs[0]?.riderId || "");
    } catch (err) {
      toast.error("Could not load rider controls", {
        description: err instanceof Error ? err.message : "The gateway rejected the request.",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = useCallback(
    async (label: string, action: () => Promise<unknown>) => {
      setBusy(true);
      try {
        await action();
        toast.success(label);
        await load();
      } catch (err) {
        toast.error(`${label} failed`, {
          description: err instanceof Error ? err.message : "The gateway rejected the change.",
        });
      } finally {
        setBusy(false);
      }
    },
    [load],
  );

  const toggleBlock = (rider: DeliveryRider) => {
    const blocked = Boolean(rider.orderBlockedUntil);
    void act(blocked ? "Order block lifted" : "Orders blocked for 24h", () =>
      updateDeliveryRiderControls(rider.riderId, {
        orderBlockedUntil: blocked ? null : NEXT_24H(),
      }),
    );
  };

  const toggleRestrict = (rider: DeliveryRider) => {
    const restricted = Boolean(rider.incentiveRestrictedUntil);
    void act(restricted ? "Incentive restriction lifted" : "Incentives restricted for 24h", () =>
      updateDeliveryRiderControls(rider.riderId, {
        incentiveRestrictedUntil: restricted ? null : NEXT_24H(),
      }),
    );
  };

  const submitBlackmark = () => {
    if (!markRider) return;
    void act("Blackmark recorded", async () => {
      await createDeliveryBlackmark({
        riderId: markRider,
        reason: markReason,
        note: markNote.trim(),
      });
      setMarkNote("");
    });
  };

  const submitRule = () => {
    const threshold = Number(ruleThreshold);
    const bonusPaisa = Math.round(Number(ruleBonus) * 100);
    if (!ruleTitle.trim() || !Number.isFinite(threshold) || threshold <= 0 || bonusPaisa <= 0) {
      toast.error("Enter a title, threshold and bonus");
      return;
    }
    void act("Incentive rule created", async () => {
      await createDeliveryIncentiveRule({
        title: ruleTitle.trim(),
        ...(ruleZoneId.trim() ? { zoneId: ruleZoneId.trim() } : {}),
        metric: ruleMetric,
        threshold,
        bonusPaisa,
        active: true,
        validFrom: new Date().toISOString(),
        validTo: null,
      });
      setRuleTitle("");
    });
  };

  const toggleRule = (rule: DeliveryIncentiveRule) => {
    void act(rule.active ? "Rule paused" : "Rule activated", () =>
      updateDeliveryIncentiveRule(rule.ruleId, {
        title: rule.title,
        metric: rule.metric,
        threshold: rule.threshold,
        bonusPaisa: rule.bonusPaisa,
        active: !rule.active,
        ...(rule.zoneId ? { zoneId: rule.zoneId } : {}),
        validFrom: rule.validFrom,
        validTo: rule.validTo ?? null,
      }),
    );
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Rider controls"
        description="Health, order blocks, incentive restrictions, blackmarks and incentive rules."
      />

      <SectionCard title="Active riders">
        <DataShell
          loading={loading}
          isEmpty={riders.length === 0}
          empty={<EmptyState title="No active riders" description="Activated riders appear here." />}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Rider</TableHead>
                <TableHead className="text-right">Health</TableHead>
                <TableHead>Order block</TableHead>
                <TableHead>Incentives</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {riders.map((r) => (
                <TableRow key={r.riderId} className="h-12">
                  <TableCell className="text-[13px] font-medium">
                    {r.fullName || r.riderId}
                    <p className="text-[11px] text-muted-foreground">{r.stateCode}</p>
                  </TableCell>
                  <TableCell className="num text-right text-[13px] font-semibold">
                    {r.healthScore ?? 100}
                  </TableCell>
                  <TableCell className="text-[12px]">
                    {r.orderBlockedUntil ? <StatusPill status="BLOCKED" /> : <span className="text-muted-foreground">—</span>}
                    {r.orderBlockedUntil ? (
                      <p className="num text-[11px] text-muted-foreground">until {formatDate(r.orderBlockedUntil)}</p>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-[12px]">
                    {r.incentiveRestrictedUntil ? <StatusPill status="RESTRICTED" /> : <span className="text-muted-foreground">—</span>}
                    {r.incentiveRestrictedUntil ? (
                      <p className="num text-[11px] text-muted-foreground">until {formatDate(r.incentiveRestrictedUntil)}</p>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => toggleBlock(r)}>
                        {r.orderBlockedUntil ? "Unblock" : "Block 24h"}
                      </Button>
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => toggleRestrict(r)}>
                        {r.incentiveRestrictedUntil ? "Lift restriction" : "Restrict 24h"}
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>

      <SectionCard title="Blackmarks">
        <div className="flex flex-wrap items-end gap-2 px-4 pb-3">
          <label className="text-[12px] text-muted-foreground">
            Rider
            <select
              className="mt-1 block h-[36px] rounded-md border border-border bg-background px-2 text-[13px] text-foreground"
              value={markRider}
              onChange={(e) => setMarkRider(e.target.value)}
            >
              {riders.map((r) => (
                <option key={r.riderId} value={r.riderId}>
                  {r.fullName || r.riderId}
                </option>
              ))}
            </select>
          </label>
          <label className="text-[12px] text-muted-foreground">
            Reason
            <select
              className="mt-1 block h-[36px] rounded-md border border-border bg-background px-2 text-[13px] text-foreground"
              value={markReason}
              onChange={(e) => setMarkReason(e.target.value as DeliveryBlackmarkReason)}
            >
              {REASONS.map((r) => (
                <option key={r.key} value={r.key}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>
          <Input
            className="h-[36px] w-56"
            placeholder="Note (optional)"
            value={markNote}
            onChange={(e) => setMarkNote(e.target.value)}
            maxLength={500}
          />
          <Button size="sm" disabled={busy || !markRider} onClick={submitBlackmark}>
            Add blackmark
          </Button>
        </div>
        <DataShell
          loading={loading}
          isEmpty={blackmarks.length === 0}
          empty={<EmptyState title="No blackmarks" description="Recorded rider blackmarks appear here." />}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Rider</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead className="text-right">Health Δ</TableHead>
                <TableHead>Recorded</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {blackmarks.map((bm) => (
                <TableRow key={bm.blackmarkId} className="h-12">
                  <TableCell className="text-[12px] font-medium">{bm.riderId}</TableCell>
                  <TableCell className="text-[12px]">
                    {REASONS.find((r) => r.key === bm.reason)?.label ?? bm.reason}
                    {bm.note ? <p className="text-[11px] text-muted-foreground">{bm.note}</p> : null}
                  </TableCell>
                  <TableCell className="num text-right text-[12px]">{bm.healthDelta}</TableCell>
                  <TableCell className="num text-[12px]">{formatDate(bm.createdAt)}</TableCell>
                  <TableCell>
                    <StatusPill status={bm.revokedAt ? "REVOKED" : "ACTIVE"} />
                  </TableCell>
                  <TableCell className="text-right">
                    {!bm.revokedAt ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void act("Blackmark revoked", () => revokeDeliveryBlackmark(bm.blackmarkId))}
                      >
                        Revoke
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>

      <SectionCard title="Incentive rules">
        <div className="flex flex-wrap items-end gap-2 px-4 pb-3">
          <Input
            className="h-[36px] w-44"
            placeholder="Title"
            value={ruleTitle}
            onChange={(e) => setRuleTitle(e.target.value)}
          />
          <Input
            className="h-[36px] w-36"
            placeholder="Zone ID (blank = all)"
            value={ruleZoneId}
            onChange={(e) => setRuleZoneId(e.target.value)}
            aria-label="Zone ID"
          />
          <select
            className="h-[36px] rounded-md border border-border bg-background px-2 text-[13px] text-foreground"
            value={ruleMetric}
            onChange={(e) => setRuleMetric(e.target.value as DeliveryIncentiveMetric)}
          >
            {METRICS.map((m) => (
              <option key={m.key} value={m.key}>
                {m.label}
              </option>
            ))}
          </select>
          <Input
            className="num h-[36px] w-24"
            type="number"
            min={1}
            value={ruleThreshold}
            onChange={(e) => setRuleThreshold(e.target.value)}
            aria-label="Threshold"
          />
          <Input
            className="num h-[36px] w-28"
            type="number"
            min={1}
            value={ruleBonus}
            onChange={(e) => setRuleBonus(e.target.value)}
            aria-label="Bonus in rupees"
          />
          <Button size="sm" disabled={busy} onClick={submitRule}>
            Add rule
          </Button>
        </div>
        <DataShell
          loading={loading}
          isEmpty={rules.length === 0}
          empty={<EmptyState title="No incentive rules" description="Riders see only active rules." />}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Title</TableHead>
                <TableHead>Zone</TableHead>
                <TableHead>Metric</TableHead>
                <TableHead className="text-right">Threshold</TableHead>
                <TableHead className="text-right">Bonus</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rules.map((rule) => (
                <TableRow key={rule.ruleId} className="h-12">
                  <TableCell className="text-[13px] font-medium">{rule.title}</TableCell>
                  <TableCell className="text-[12px]">{rule.zoneId || "All zones"}</TableCell>
                  <TableCell className="text-[12px]">
                    {METRICS.find((m) => m.key === rule.metric)?.label ?? rule.metric}
                  </TableCell>
                  <TableCell className="num text-right text-[12px]">{rule.threshold}</TableCell>
                  <TableCell className="num text-right text-[12px]">
                    ₹{(rule.bonusPaisa / 100).toLocaleString("en-IN")}
                  </TableCell>
                  <TableCell>
                    <StatusPill status={rule.active ? "ACTIVE" : "PAUSED"} />
                  </TableCell>
                  <TableCell className="text-right">
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => toggleRule(rule)}>
                      {rule.active ? "Pause" : "Activate"}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>
    </div>
  );
}
