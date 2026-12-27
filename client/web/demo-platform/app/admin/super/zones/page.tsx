import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "Zones",
  "Delivery zones drawn as real H3 cells: paint a boundary, split or merge zones and watch live demand.",
);

export default function Page() {
  return <PageClient />;
}
