import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "Alert health check",
  "Check notification permission, full-screen intent, alarm volume, DND and battery optimization for seller order alerts.",
);

export default function Page() {
  return <PageClient />;
}
