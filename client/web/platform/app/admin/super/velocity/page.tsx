import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "Vertical velocity",
  "Mart, Food and Pharma order velocity with top categories, filtered by district and zone.",
);

export default function Page() {
  return <PageClient />;
}
