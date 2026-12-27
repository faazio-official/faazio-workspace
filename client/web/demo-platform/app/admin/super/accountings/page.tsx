import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "Accountings",
  "Platform collections, revenue, GST, discounts and district coverage across districts, zones and sellers.",
);

export default function Page() {
  return <PageClient />;
}
