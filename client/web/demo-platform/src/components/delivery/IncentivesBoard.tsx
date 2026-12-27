"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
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
  archiveDeliveryIncentiveRule,
  createDeliveryIncentiveRule,
  listDeliveryIncentiveRules,
  updateDeliveryIncentiveRule,
  type DeliveryIncentiveMetric,
  type DeliveryIncentiveRule,
  type DeliveryIncentiveRuleInput,
} from "@/lib/api/delivery";
import { listZones, type AdminZone } from "@/lib/api/zones";

const METRICS: { key: DeliveryIncentiveMetric; label: string }[] = [
  { key: "DAILY_ORDERS", label: "Daily orders" },
  { key: "WEEKLY_ORDERS", label: "Weekly orders" },
  { key: "REFERRALS", label: "Referrals" },
];

interface RuleForm {
  title: string;
  metric: DeliveryIncentiveMetric;
  threshold: string;
  bonusRupees: string;
  zoneId: string;
  validFrom: string;
  validTo: string;
  active: boolean;
}

function toLocalInput(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function emptyForm(): RuleForm {
  return {
    title: "",
    metric: "DAILY_ORDERS",
    threshold: "5",
    bonusRupees: "40",
    zoneId: "",
    validFrom: toLocalInput(new Date().toISOString()),
    validTo: "",
    active: true,
  };
}

function formFromRule(rule: DeliveryIncentiveRule): RuleForm {
  return {
    title: rule.title,
    metric: rule.metric,
    threshold: String(rule.threshold),
    bonusRupees: String(rule.bonusPaisa / 100),
    zoneId: rule.zoneId ?? "",
    validFrom: toLocalInput(rule.validFrom),
    validTo: rule.validTo ? toLocalInput(rule.validTo) : "",
    active: rule.active,
  };
}

function buildPayload(form: RuleForm): DeliveryIncentiveRuleInput | null {
  const threshold = Number(form.threshold);
  const bonusPaisa = Math.round(Number(form.bonusRupees) * 100);
  const from = new Date(form.validFrom);
  if (!form.title.trim() || !Number.isFinite(threshold) || threshold <= 0 || bonusPaisa <= 0) {
    return null;
  }
  if (Number.isNaN(from.getTime())) return null;
  let validTo: string | null = null;
  if (form.validTo.trim()) {
    const to = new Date(form.validTo);
    if (Number.isNaN(to.getTime()) || to.getTime() <= from.getTime()) return null;
    validTo = to.toISOString();
  }
  const payload: DeliveryIncentiveRuleInput = {
    title: form.title.trim(),
    metric: form.metric,
    threshold,
    bonusPaisa,
    active: form.active,
    validFrom: from.toISOString(),
    validTo,
  };
  if (form.zoneId) payload.zoneId = form.zoneId;
  return payload;
}

export function IncentivesBoard() {
  const [rules, setRules] = useState<DeliveryIncentiveRule[]>([]);
  const [zones, setZones] = useState<AdminZone[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [statusFilter, setStatusFilter] = useState<"ALL" | "ACTIVE" | "PAUSED">("ALL");
  const [zoneFilter, setZoneFilter] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<RuleForm>(emptyForm);

  const load = useCallback(async () => {
    if (!remoteConfigured()) {
      setRules([]);
      setZones([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [rulesRes, zonesRes] = await Promise.all([
        listDeliveryIncentiveRules(),
        listZones().catch(() => ({ zones: [] as AdminZone[] })),
      ]);
      setRules(rulesRes.rules ?? []);
      setZones(zonesRes.zones ?? []);
    } catch (err) {
      toast.error("Could not load incentive rules", {
        description: err instanceof Error ? err.message : "The gateway rejected the request.",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const zoneName = useMemo(() => {
    const map = new Map<string, string>();
    for (const z of zones) map.set(z.zoneId, z.zoneName || z.zoneId);
    return map;
  }, [zones]);

  const filtered = useMemo(
    () =>
      rules.filter((rule) => {
        if (statusFilter === "ACTIVE" && !rule.active) return false;
        if (statusFilter === "PAUSED" && rule.active) return false;
        if (zoneFilter && (rule.zoneId ?? "") !== zoneFilter) return false;
        return true;
      }),
    [rules, statusFilter, zoneFilter],
  );

  const activeCount = rules.filter((r) => r.active).length;

  const openCreate = () => {
    setEditingId(null);
    setForm(emptyForm());
    setFormOpen(true);
  };

  const openEdit = (rule: DeliveryIncentiveRule) => {
    setEditingId(rule.ruleId);
    setForm(formFromRule(rule));
    setFormOpen(true);
  };

  const closeForm = () => {
    setFormOpen(false);
    setEditingId(null);
    setForm(emptyForm());
  };

  const save = async () => {
    const payload = buildPayload(form);
    if (!payload) {
      toast.error("Enter a title, positive threshold and bonus, and a valid date range");
      return;
    }
    setBusy(true);
    try {
      if (editingId) {
        await updateDeliveryIncentiveRule(editingId, payload);
        toast.success("Incentive rule updated");
      } else {
        await createDeliveryIncentiveRule(payload);
        toast.success("Incentive rule created");
      }
      closeForm();
      await load();
    } catch (err) {
      toast.error(editingId ? "Could not update rule" : "Could not create rule", {
        description: err instanceof Error ? err.message : "The gateway rejected the request.",
      });
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (rule: DeliveryIncentiveRule) => {
    setBusy(true);
    try {
      const payload: DeliveryIncentiveRuleInput = {
        title: rule.title,
        metric: rule.metric,
        threshold: rule.threshold,
        bonusPaisa: rule.bonusPaisa,
        active: !rule.active,
        validFrom: rule.validFrom,
        validTo: rule.validTo || null,
      };
      if (rule.zoneId) payload.zoneId = rule.zoneId;
      await updateDeliveryIncentiveRule(rule.ruleId, payload);
      toast.success(rule.active ? "Rule paused" : "Rule activated");
      await load();
    } catch (err) {
      toast.error("Could not change rule status", {
        description: err instanceof Error ? err.message : "The gateway rejected the request.",
      });
    } finally {
      setBusy(false);
    }
  };

  const archive = async (rule: DeliveryIncentiveRule) => {
    if (typeof window !== "undefined" && !window.confirm(`Archive "${rule.title}"? Riders stop seeing it; past awards stay.`)) {
      return;
    }
    setBusy(true);
    try {
      await archiveDeliveryIncentiveRule(rule.ruleId);
      toast.success("Incentive rule archived");
      if (editingId === rule.ruleId) closeForm();
      await load();
    } catch (err) {
      toast.error("Could not archive rule", {
        description: err instanceof Error ? err.message : "The gateway rejected the request.",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="Delivery incentives"
        description="Order-count and referral bonuses riders see in the Faazio Delivery Partner app."
        actions={
          <Button size="sm" disabled={busy || !remoteConfigured()} onClick={openCreate}>
            New rule
          </Button>
        }
      />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <SectionCard>
          <div className="px-4 py-3">
            <p className="text-[12px] text-muted-foreground">Live rules</p>
            <p className="num text-[20px] font-semibold">{rules.length}</p>
          </div>
        </SectionCard>
        <SectionCard>
          <div className="px-4 py-3">
            <p className="text-[12px] text-muted-foreground">Active</p>
            <p className="num text-[20px] font-semibold">{activeCount}</p>
          </div>
        </SectionCard>
        <SectionCard>
          <div className="px-4 py-3">
            <p className="text-[12px] text-muted-foreground">Paused</p>
            <p className="num text-[20px] font-semibold">{rules.length - activeCount}</p>
          </div>
        </SectionCard>
        <SectionCard>
          <div className="px-4 py-3">
            <p className="text-[12px] text-muted-foreground">Zones covered</p>
            <p className="num text-[20px] font-semibold">
              {rules.some((r) => !r.zoneId) ? "All" : new Set(rules.map((r) => r.zoneId)).size}
            </p>
          </div>
        </SectionCard>
      </div>

      {formOpen ? (
        <SectionCard title={editingId ? "Edit incentive rule" : "New incentive rule"}>
          <div className="grid gap-3 px-4 pb-4 sm:grid-cols-2 lg:grid-cols-4">
            <label className="flex flex-col gap-1 text-[12px] text-muted-foreground">
              Title
              <Input
                className="h-[36px]"
                placeholder="Weekend boost"
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
              />
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-muted-foreground">
              Metric
              <select
                className="h-[36px] rounded-md border border-border bg-background px-2 text-[13px] text-foreground"
                value={form.metric}
                onChange={(e) => setForm({ ...form, metric: e.target.value as DeliveryIncentiveMetric })}
              >
                {METRICS.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-muted-foreground">
              Orders / referrals needed
              <Input
                className="num h-[36px]"
                type="number"
                min={1}
                value={form.threshold}
                onChange={(e) => setForm({ ...form, threshold: e.target.value })}
              />
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-muted-foreground">
              Bonus (₹)
              <Input
                className="num h-[36px]"
                type="number"
                min={1}
                value={form.bonusRupees}
                onChange={(e) => setForm({ ...form, bonusRupees: e.target.value })}
              />
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-muted-foreground">
              Zone
              <select
                className="h-[36px] rounded-md border border-border bg-background px-2 text-[13px] text-foreground"
                value={form.zoneId}
                onChange={(e) => setForm({ ...form, zoneId: e.target.value })}
              >
                <option value="">All zones</option>
                {zones.map((z) => (
                  <option key={z.zoneId} value={z.zoneId}>
                    {z.zoneName || z.zoneId}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-muted-foreground">
              Valid from
              <Input
                className="h-[36px]"
                type="datetime-local"
                value={form.validFrom}
                onChange={(e) => setForm({ ...form, validFrom: e.target.value })}
              />
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-muted-foreground">
              Valid until (optional)
              <Input
                className="h-[36px]"
                type="datetime-local"
                value={form.validTo}
                onChange={(e) => setForm({ ...form, validTo: e.target.value })}
              />
            </label>
            <label className="flex items-center gap-2 self-end pb-2 text-[13px]">
              <input
                type="checkbox"
                checked={form.active}
                onChange={(e) => setForm({ ...form, active: e.target.checked })}
              />
              Active
            </label>
          </div>
          <div className="flex items-center gap-2 border-t border-border px-4 py-3">
            <Button size="sm" disabled={busy} onClick={save}>
              {editingId ? "Save changes" : "Create rule"}
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={closeForm}>
              Cancel
            </Button>
          </div>
        </SectionCard>
      ) : null}

      <SectionCard title="Rules">
        <div className="flex flex-wrap items-center gap-2 px-4 pb-3">
          <select
            className="h-[36px] rounded-md border border-border bg-background px-2 text-[13px] text-foreground"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as "ALL" | "ACTIVE" | "PAUSED")}
            aria-label="Filter by status"
          >
            <option value="ALL">All statuses</option>
            <option value="ACTIVE">Active</option>
            <option value="PAUSED">Paused</option>
          </select>
          <select
            className="h-[36px] rounded-md border border-border bg-background px-2 text-[13px] text-foreground"
            value={zoneFilter}
            onChange={(e) => setZoneFilter(e.target.value)}
            aria-label="Filter by zone"
          >
            <option value="">All zones</option>
            {zones.map((z) => (
              <option key={z.zoneId} value={z.zoneId}>
                {z.zoneName || z.zoneId}
              </option>
            ))}
          </select>
          <Button size="sm" variant="outline" disabled={loading} onClick={() => void load()}>
            Refresh
          </Button>
        </div>
        <DataShell
          loading={loading}
          isEmpty={filtered.length === 0}
          empty={
            <EmptyState
              title="No incentive rules"
              description="Create a rule so riders see a bonus target in their app."
            />
          }
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Title</TableHead>
                <TableHead>Zone</TableHead>
                <TableHead>Metric</TableHead>
                <TableHead className="text-right">Target</TableHead>
                <TableHead className="text-right">Bonus</TableHead>
                <TableHead>Window</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((rule) => (
                <TableRow key={rule.ruleId} className="h-12">
                  <TableCell className="text-[13px] font-medium">{rule.title}</TableCell>
                  <TableCell className="text-[12px]">
                    {rule.zoneId ? zoneName.get(rule.zoneId) ?? rule.zoneId : "All zones"}
                  </TableCell>
                  <TableCell className="text-[12px]">
                    {METRICS.find((m) => m.key === rule.metric)?.label ?? rule.metric}
                  </TableCell>
                  <TableCell className="num text-right text-[12px]">{rule.threshold}</TableCell>
                  <TableCell className="num text-right text-[12px]">
                    ₹{(rule.bonusPaisa / 100).toLocaleString("en-IN")}
                  </TableCell>
                  <TableCell className="text-[12px] text-muted-foreground">
                    {formatDate(rule.validFrom)}
                    {rule.validTo ? ` – ${formatDate(rule.validTo)}` : " – open"}
                  </TableCell>
                  <TableCell>
                    <StatusPill status={rule.active ? "ACTIVE" : "PAUSED"} />
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1.5">
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => openEdit(rule)}>
                        Edit
                      </Button>
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => void toggle(rule)}>
                        {rule.active ? "Pause" : "Activate"}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="text-destructive"
                        disabled={busy}
                        onClick={() => void archive(rule)}
                      >
                        Archive
                      </Button>
                    </div>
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
