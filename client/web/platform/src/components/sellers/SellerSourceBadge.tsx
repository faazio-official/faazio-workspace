import { Badge } from "@/components/ui/badge";
import type { SellerRecord } from "@/data/types";

/**
 * Where a seller application came from.
 *
 * The gateway stores `source` on every seller row ("app" from the mobile registration, "web" from the
 * public sell-with-us page) and returns it on the list and detail reads. Rows written before the
 * column existed read back as "app" (the gateway's default), so there is exactly one badge per seller:
 * Landing Page or Customer App.
 */
export function SellerSourceBadge({ source }: { source: SellerRecord["source"] }) {
  const web = source === "web";
  return (
    <Badge variant="outline" className="text-[11px] font-medium">
      {web ? "Landing Page" : "Customer App"}
    </Badge>
  );
}
