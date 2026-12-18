"use client";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { SectionCard } from "@/components/patterns/SectionCard";
import { ComponentHelp } from "@/components/patterns/ComponentHelp";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDateTime, formatINR, formatNumber } from "@/lib/format";
import { updateRewardRates } from "@/lib/api";
import type { StreakAchiever } from "@/data/types";
import {
  usePortalLoading,
  useRewardLedger,
  useRewardRates,
  useStreakAchievers,
} from "@/lib/api/hooks";
import { StatusPill } from "@/components/patterns/Pills";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

function SuperRewards() {
  const rates = useRewardRates();
  const ledger = useRewardLedger();
  const achievers = useStreakAchievers(rates.streakTargetDays - 1);
  const loading = usePortalLoading();
  const [selected, setSelected] = useState<StreakAchiever | null>(null);
  const [form, setForm] = useState({
    coinEarnRate: String(rates.coinEarnRate),
    earnMartRate: String(rates.earnMartRate),
    earnFoodRate: String(rates.earnFoodRate),
    earnPharmaRate: String(rates.earnPharmaRate),
    coinRedeemRate: String(rates.coinRedeemRate),
    streakTargetDays: String(rates.streakTargetDays),
    milestone6Percent: String(rates.milestone6Percent),
    discountCardPercent: String(rates.discountCardPercent),
    cardValidityDays: String(rates.cardValidityDays),
  });
  const [redeemApp, setRedeemApp] = useState(rates.redeemApp);

  useEffect(() => {
    setForm({
      coinEarnRate: String(rates.coinEarnRate),
      earnMartRate: String(rates.earnMartRate),
      earnFoodRate: String(rates.earnFoodRate),
      earnPharmaRate: String(rates.earnPharmaRate),
      coinRedeemRate: String(rates.coinRedeemRate),
      streakTargetDays: String(rates.streakTargetDays),
      milestone6Percent: String(rates.milestone6Percent),
      discountCardPercent: String(rates.discountCardPercent),
      cardValidityDays: String(rates.cardValidityDays),
    });
    setRedeemApp(rates.redeemApp);
  }, [rates]);

  function save() {
    const parsed = {
      coinEarnRate: Number(form.coinEarnRate),
      earnMartRate: Number(form.earnMartRate),
      earnFoodRate: Number(form.earnFoodRate),
      earnPharmaRate: Number(form.earnPharmaRate),
      coinRedeemRate: Number(form.coinRedeemRate),
      streakTargetDays: Number(form.streakTargetDays),
      milestone6Percent: Number(form.milestone6Percent),
      discountCardPercent: Number(form.discountCardPercent),
      cardValidityDays: Number(form.cardValidityDays),
    };
    if (Object.values(parsed).some((v) => !Number.isFinite(v) || v < 0)) {
      toast.error("Enter valid non-negative numbers");
      return;
    }
    if (parsed.earnMartRate < 1 || parsed.earnFoodRate < 1 || parsed.earnPharmaRate < 1) {
      toast.error("An earn rate must be at least ₹1 per coin");
      return;
    }
    if (!["MART", "FOOD", "PHARMA"].includes(redeemApp)) {
      toast.error("Pick where coins can be spent");
      return;
    }
    updateRewardRates({ ...parsed, redeemApp });
    toast.success("Rewards program updated");
  }

  return (
    <div className="space-y-4">
      <SuperHubTabs hub="customers" />

      <PageHeader title="Rewards" description="Earn and redeem rates. The ledger is server-written." />

      <SectionCard title="Earn rates by app">
        <p className="mb-4 text-[12px] text-muted-foreground">
          How many rupees a customer must spend to earn one FaazioCoin, per app. The rate in force when
          an order is paid is snapshotted on that order, so changes apply from the next paid order.
        </p>
        <div className="grid gap-4 md:grid-cols-3">
          <Field
            id="earn-mart"
            label="Mart (₹ per coin)"
            value={form.earnMartRate}
            onChange={(v) => setForm({ ...form, earnMartRate: v })}
          />
          <Field
            id="earn-food"
            label="Food (₹ per coin)"
            value={form.earnFoodRate}
            onChange={(v) => setForm({ ...form, earnFoodRate: v })}
          />
          <Field
            id="earn-pharma"
            label="Pharma (₹ per coin)"
            value={form.earnPharmaRate}
            onChange={(v) => setForm({ ...form, earnPharmaRate: v })}
          />
        </div>
        <div className="mt-4 max-w-xs space-y-1.5">
          <Label htmlFor="redeem-app">Coins can be spent on</Label>
          <Select value={redeemApp} onValueChange={setRedeemApp}>
            <SelectTrigger id="redeem-app" className="h-[36px]">
              <SelectValue placeholder="Pick an app" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="FOOD">Food only</SelectItem>
              <SelectItem value="MART">Mart only</SelectItem>
              <SelectItem value="PHARMA">Pharma only</SelectItem>
            </SelectContent>
          </Select>
          <p className="text-[12px] text-muted-foreground">
            Checkout rejects a coin redemption on every other app.
          </p>
        </div>
      </SectionCard>

      <SectionCard title="FaazioCoins program">
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          <Field
            id="earn"
            label="Earn rate (₹ per coin)"
            hintId="earn-rate"
            value={form.coinEarnRate}
            onChange={(v) => setForm({ ...form, coinEarnRate: v })}
          />
          <Field
            id="redeem"
            label="Redeem rate (coins per ₹1)"
            hintId="redeem-rate"
            value={form.coinRedeemRate}
            onChange={(v) => setForm({ ...form, coinRedeemRate: v })}
          />
          <Field
            id="streak"
            label="Streak target (days)"
            hintId="streak-target"
            value={form.streakTargetDays}
            onChange={(v) => setForm({ ...form, streakTargetDays: v })}
          />
          <Field
            id="milestone6"
            label="Day-6 milestone (%)"
            hintId="milestone-6"
            value={form.milestone6Percent}
            onChange={(v) => setForm({ ...form, milestone6Percent: v })}
          />
          <Field
            id="card"
            label="Day-7 card discount (%)"
            hintId="discount-card"
            value={form.discountCardPercent}
            onChange={(v) => setForm({ ...form, discountCardPercent: v })}
          />
          <Field
            id="validity"
            label="Card validity (days)"
            hintId="card-validity"
            value={form.cardValidityDays}
            onChange={(v) => setForm({ ...form, cardValidityDays: v })}
          />
        </div>
        <div className="mt-4 flex items-center justify-between">
          <p className="num text-[12px] text-muted-foreground">
            {rates.updatedAt ? `Last updated ${formatDateTime(rates.updatedAt)}` : "Using frozen defaults"}
          </p>
          <div className="flex items-center gap-1.5">
            <ComponentHelp id="save-program" label="About saving the program" />
            <Button size="sm" onClick={save}>
              Save program
            </Button>
          </div>
        </div>
      </SectionCard>

      <SectionCard
        title={`Reached the day-${Math.max(1, rates.streakTargetDays - 1)} streak`}
        bodyClassName="p-0"
      >
        <DataShell
          loading={achievers.loading}
          isEmpty={(achievers.data?.items.length ?? 0) === 0}
          empty={
            <EmptyState
              title="Nobody has reached it yet"
              description="Customers appear here the moment their order streak hits the day-6 milestone."
            />
          }
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Customer</TableHead>
                <TableHead>Phone</TableHead>
                <TableHead className="text-right">Orders</TableHead>
                <TableHead className="text-right">Spend</TableHead>
                <TableHead className="text-right">Best streak</TableHead>
                <TableHead>Reached</TableHead>
                <TableHead className="text-right">Detail</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(achievers.data?.items ?? []).map((a) => (
                <TableRow key={a.userId} className="h-12">
                  <TableCell className="font-medium">{a.name || "—"}</TableCell>
                  <TableCell className="num text-muted-foreground">{a.phone || "—"}</TableCell>
                  <TableCell className="num text-right">{formatNumber(a.ordersCount)}</TableCell>
                  <TableCell className="num text-right">{formatINR(a.spendRupees * 100)}</TableCell>
                  <TableCell className="num text-right">{a.bestStreak}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {a.reachedAt ? formatDateTime(a.reachedAt) : "—"}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button size="sm" variant="outline" onClick={() => setSelected(a)}>
                      View
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>

      <Dialog open={!!selected} onOpenChange={(open) => !open && setSelected(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{selected?.name || "Customer"}</DialogTitle>
            <DialogDescription>
              Streak milestone detail, read live from the gateway.
            </DialogDescription>
          </DialogHeader>
          {selected ? (
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <Detail label="Username" value={selected.name || "—"} />
              <Detail label="Phone" value={selected.phone || "—"} />
              <Detail label="Email" value={selected.email || "—"} />
              <Detail label="Orders placed" value={formatNumber(selected.ordersCount)} />
              <Detail label="Total spend" value={formatINR(selected.spendRupees * 100)} />
              <Detail label="Best streak" value={`${selected.bestStreak} days`} />
              <Detail
                label="Milestone reached"
                value={selected.reachedAt ? formatDateTime(selected.reachedAt) : "—"}
              />
              <Detail label="Account id" value={selected.userId} />
            </dl>
          ) : null}
        </DialogContent>
      </Dialog>

      <SectionCard title="Recent coin ledger" bodyClassName="p-0">
        <DataShell
          loading={loading}
          isEmpty={ledger.length === 0}
          empty={<EmptyState title="No ledger entries" description="Coin activity appears as orders complete." />}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Entry</TableHead>
                <TableHead>Type</TableHead>
                <TableHead className="text-right">Coins</TableHead>
                <TableHead className="text-right">Rupees</TableHead>
                <TableHead>Order</TableHead>
                <TableHead>When</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {ledger.map((e) => (
                <TableRow key={e.entryId} className="h-12">
                  <TableCell className="num text-muted-foreground">{e.entryId}</TableCell>
                  <TableCell className="font-medium">{e.type}</TableCell>
                  <TableCell className={`num text-right ${e.coins < 0 ? "text-destructive" : "text-success"}`}>
                    {e.coins > 0 ? `+${formatNumber(e.coins)}` : formatNumber(e.coins)}
                  </TableCell>
                  <TableCell className="num text-right text-muted-foreground">{e.rupees}</TableCell>
                  <TableCell className="num text-muted-foreground">{e.orderId ?? "—"}</TableCell>
                  <TableCell className="text-muted-foreground">{formatDateTime(e.at)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>
    </div>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="space-y-0.5">
      <dt className="text-[12px] uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="num text-foreground">{value}</dd>
    </div>
  );
}

function Field({
  id,
  label,
  hintId,
  value,
  onChange,
}: {
  id: string;
  label: string;
  hintId?: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5">
        <Label htmlFor={id}>{label}</Label>
        {hintId ? <ComponentHelp id={hintId} label={`About ${label}`} /> : null}
      </div>
      <Input id={id} className="num" value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

export default SuperRewards;