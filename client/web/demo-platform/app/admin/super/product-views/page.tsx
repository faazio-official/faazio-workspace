import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "Product visits",
  "Daily customer visits from the app and how many of those views turned into orders, per store.",
);

export default function Page() {
  return <PageClient />;
}
