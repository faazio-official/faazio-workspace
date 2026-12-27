"use client";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { StatusPill } from "@/components/patterns/Pills";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatINR, formatNumber } from "@/lib/format";
import { fetchSellerCombos, createSellerCombo, type SellerCombo } from "@/lib/api";
import { useSellerStores, useLiveProducts } from "@/lib/api/hooks";

export default function SellerCombos() {
  const stores = useSellerStores().stores;
  const products = useLiveProducts({});
  const [combos, setCombos] = useState<SellerCombo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [storeId, setStoreId] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setCombos(await fetchSellerCombos());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load combos");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setStep(0);
    setName("");
    setPrice("");
    setPicked([]);
    setStoreId(stores[0]?.storeId ?? "");
    setOpen(true);
  };

  const save = async () => {
    if (!name.trim() || !(Number(price) > 0) || picked.length < 2 || !storeId) return;
    setSaving(true);
    try {
      await createSellerCombo({
        storeId,
        name: name.trim(),
        itemIds: picked,
        price: Math.round(Number(price) * 100),
      });
      toast.success("Combo saved");
      setOpen(false);
      await load();
    } catch (err) {
      toast.error("Could not save the combo", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSaving(false);
    }
  };

  const items = products.data.filter((p) => !storeId || p.storeId === storeId);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Combos"
        description="Bundle two or more items at one price and track views and orders."
        actions={
          <Button size="sm" onClick={openCreate}>
            New combo
          </Button>
        }
      />
      <SectionCard bodyClassName="p-0">
        <DataShell
          loading={loading}
          error={error}
          isEmpty={combos.length === 0}
          empty={<EmptyState title="No combos yet" description="Create a bundle of two or more items." />}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Combo</TableHead>
                <TableHead>Store</TableHead>
                <TableHead className="text-right">Price</TableHead>
                <TableHead className="text-right">Views</TableHead>
                <TableHead className="text-right">Orders</TableHead>
                <TableHead className="text-right">Conversion</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {combos.map((c) => (
                <TableRow key={c.comboId} className="h-12">
                  <TableCell className="text-[13px] font-medium">{c.name}</TableCell>
                  <TableCell className="text-[12px]">{c.storeName || c.storeId}</TableCell>
                  <TableCell className="num text-right">{formatINR(c.comboPricePaisa)}</TableCell>
                  <TableCell className="num text-right">{formatNumber(c.viewsCount)}</TableCell>
                  <TableCell className="num text-right">{formatNumber(c.ordersCount)}</TableCell>
                  <TableCell className="num text-right">{c.conversionPct.toFixed(1)}%</TableCell>
                  <TableCell>
                    <StatusPill status={c.active ? "ACTIVE" : "PAUSED"} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-md">
          <SheetHeader>
            <SheetTitle>New combo · step {step + 1} of 2</SheetTitle>
          </SheetHeader>
          <div className="space-y-4 px-4 pb-4">
            {step === 0 ? (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="combo-name">Combo name</Label>
                  <Input id="combo-name" value={name} onChange={(e) => setName(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="combo-price">Combo price (₹)</Label>
                  <Input
                    id="combo-price"
                    type="number"
                    value={price}
                    onChange={(e) => setPrice(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="combo-store">Store</Label>
                  <select
                    id="combo-store"
                    value={storeId}
                    onChange={(e) => {
                      setStoreId(e.target.value);
                      setPicked([]);
                    }}
                    className="h-9 w-full rounded-md border border-border bg-background px-2 text-[13px]"
                  >
                    {stores.map((s) => (
                      <option key={s.storeId} value={s.storeId}>
                        {s.name || s.storeId}
                      </option>
                    ))}
                  </select>
                </div>
              </>
            ) : (
              <div className="space-y-2">
                <p className="text-[12px] text-muted-foreground">Pick at least 2 items</p>
                <div className="max-h-[48vh] space-y-1 overflow-y-auto rounded-md border border-border p-2">
                  {items.length === 0 ? (
                    <p className="text-[12px] text-muted-foreground">No items in this store.</p>
                  ) : (
                    items.map((p) => {
                      const on = picked.includes(p.productId);
                      return (
                        <button
                          key={p.productId}
                          type="button"
                          onClick={() =>
                            setPicked((prev) =>
                              on ? prev.filter((id) => id !== p.productId) : [...prev, p.productId],
                            )
                          }
                          className={
                            on
                              ? "flex w-full items-center justify-between rounded-md bg-foreground px-2 py-1.5 text-left text-[12px] text-background"
                              : "flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-[12px]"
                          }
                        >
                          <span className="truncate pr-2">{p.name}</span>
                          <span className="num">{formatINR(p.pricePaisa)}</span>
                        </button>
                      );
                    })
                  )}
                </div>
                <p className="text-[11px] text-muted-foreground">{picked.length} selected</p>
              </div>
            )}
          </div>
          <SheetFooter className="border-t border-border px-4 py-3">
            {step === 1 ? (
              <Button variant="ghost" onClick={() => setStep(0)} disabled={saving}>
                Back
              </Button>
            ) : null}
            {step === 0 ? (
              <Button
                onClick={() => setStep(1)}
                disabled={!name.trim() || !(Number(price) > 0) || !storeId}
              >
                Next: items
              </Button>
            ) : (
              <Button onClick={() => void save()} disabled={saving || picked.length < 2}>
                {saving ? "Saving…" : "Save combo"}
              </Button>
            )}
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </div>
  );
}
