"use client";
import { CheckCircle2, AlertTriangle, Database } from "lucide-react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { SectionCard } from "@/components/patterns/SectionCard";
import { ComponentHelp } from "@/components/patterns/ComponentHelp";
import { KpiStrip } from "@/components/patterns/KpiCard";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatNumber } from "@/lib/format";
import {
  useAdSlots,
  useCampaigns,
  useCoupons,
  useOrders,
  useProducts,
  useReviews,
  useSectorCaps,
  useStock,
  useStores,
} from "@/lib/api/hooks";


function Coverage() {
  const products = useProducts();
  const stores = useStores();
  const orders = useOrders();
  const stock = useStock();
  const coupons = useCoupons();
  const ads = useAdSlots();
  const campaigns = useCampaigns();
  const caps = useSectorCaps();
  const reviews = useReviews();

  // Each surface names the table that fills it and the roles that write to that table, as short
  // pills instead of a sentence — the same set the doc's ownership matrix lists.
  const rows: { surface: string; table: string; owners: string[]; rows: number }[] = [
    {
      surface: "Mart / Food / Pharma grids, search, categories",
      table: "catalog.products",
      owners: ["Seller", "Admin"],
      rows: products.length,
    },
    {
      surface: "Store profiles and self-pickup points",
      table: "directory.stores",
      owners: ["Seller"],
      rows: stores.length,
    },
    {
      surface: "Home top ad carousel and sponsored showcase",
      table: "ads.sponsored_slots",
      owners: ["Seller", "Admin"],
      rows: ads.length,
    },
    {
      surface: "Today's offers, rails, curated picks, filter feed",
      table: "admins.sdui_layout_versions",
      owners: ["Admin"],
      rows: products.filter((p) => p.status === "ACTIVE").length,
    },
    {
      surface: "Product detail reviews, specs, highlights",
      table: "reviews.reviews",
      owners: ["Shopper", "Seller", "Admin"],
      rows: reviews.length,
    },
    {
      surface: "Stock, availability and delivery time",
      table: "inventory.stock",
      owners: ["Seller"],
      rows: stock.length,
    },
    {
      surface: "Cart and checkout coupons",
      table: "promo.coupons",
      owners: ["Admin"],
      rows: coupons.length,
    },
    {
      surface: "Orders, statuses and returns",
      table: "checkout.orders",
      owners: ["Shopper", "Seller", "Admin"],
      rows: orders.length,
    },
    {
      surface: "Pharma prescription gating",
      table: "catalog.products.is_prescription",
      owners: ["Seller", "Admin"],
      rows: products.filter((p) => p.isPrescription).length,
    },
    {
      surface: "Festival pricing on product pages",
      table: "promo.festival_campaigns / sector_caps",
      owners: ["Admin", "Seller"],
      rows: campaigns.length + caps.length,
    },
    {
      surface: "FaazioCoins rates and streak card",
      table: "ops.platform_settings",
      owners: ["Admin"],
      rows: 5,
    },
  ];

  const gaps = rows.filter((row) => row.rows === 0);

  return (
    <div className="space-y-4">
      <SuperHubTabs hub="insights" />

      <PageHeader
        title="Data Map"
        description="Zero rows here means shoppers see an empty screen."
      />

      <KpiStrip
        items={[
          { label: "Surfaces tracked", value: formatNumber(rows.length) },
          { label: "Covered", value: formatNumber(rows.length - gaps.length) },
          { label: "Gaps", value: formatNumber(gaps.length) },
        ]}
      />

      <SectionCard
        title="Surface to data mapping"
        bodyClassName="p-0"
        actions={<ComponentHelp id="coverage-table" label="About coverage" />}
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Consumer app surface</TableHead>
              <TableHead>
                <span className="inline-flex items-center gap-1.5">
                  <Database className="size-3.5" aria-hidden />
                  Owning table
                </span>
              </TableHead>
              <TableHead>Maintained by</TableHead>
                <TableHead className="text-right">
                  <span className="inline-flex items-center gap-1.5">
                    Rows
                    <ComponentHelp id="coverage-rows" label="About the row count" />
                  </span>
                </TableHead>
                <TableHead>
                  <span className="inline-flex items-center gap-1.5">
                    Coverage
                    <ComponentHelp id="coverage-status" label="About coverage status" />
                  </span>
                </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.surface} className="h-12">
                <TableCell className="text-[13px] font-medium">{row.surface}</TableCell>
                <TableCell className="num text-[12px] text-muted-foreground">{row.table}</TableCell>
                <TableCell>
                  <div className="flex flex-wrap gap-1">
                    {row.owners.map((owner) => (
                      <span
                        key={owner}
                        className="inline-flex items-center gap-1 rounded-md border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground"
                      >
                        <span aria-hidden className="size-1.5 rounded-full bg-primary/60" />
                        {owner}
                      </span>
                    ))}
                  </div>
                </TableCell>
                <TableCell className="num text-right">{formatNumber(row.rows)}</TableCell>
                <TableCell>
                  {row.rows > 0 ? (
                    <span className="flex items-center gap-1 text-[12px] font-medium text-success">
                      <CheckCircle2 className="size-4" /> Covered
                    </span>
                  ) : (
                    <span className="flex items-center gap-1 text-[12px] font-medium text-warning">
                      <AlertTriangle className="size-4" /> Needs data
                    </span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </SectionCard>
    </div>
  );
}

export default Coverage;
