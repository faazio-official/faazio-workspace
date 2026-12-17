import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "Rider controls",
  "Manage rider health, order blocks, blacklists and incentive rules across districts.",
);

export default function Page() {
  return <PageClient />;
}
