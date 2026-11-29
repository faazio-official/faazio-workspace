import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "Banners",
  "Publish the hero banner shown on Home, Mart, Food and Pharma.",
);

export default function Page() {
  return <PageClient />;
}
