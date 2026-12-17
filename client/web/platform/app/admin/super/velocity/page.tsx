import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "Orders by app",
  "Mart, Food and Pharmacy order volume with top categories, filtered by district and zone.",
);

export default function Page() {
  return <PageClient />;
}
