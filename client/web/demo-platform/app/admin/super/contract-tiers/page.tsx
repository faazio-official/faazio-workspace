import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "Contract tiers",
  "Seller contract tiers and time-boxed assignments with automatic reversion.",
);

export default function Page() {
  return <PageClient />;
}
