import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "Maps usage & cost",
  "Google Maps Platform India-SKU usage, free-cap burn and projected month-end spend in USD and INR.",
);

export default function Page() {
  return <PageClient />;
}
