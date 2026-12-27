import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "Seller ledger",
  "Product performance, platform fee, settlement balance and view-to-order conversion for one seller.",
);

export default function Page() {
  return <PageClient />;
}
