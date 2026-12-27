import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "Weather control",
  "Weather API budget, live surge overrides and the safety pause switch.",
);

export default function Page() {
  return <PageClient />;
}
