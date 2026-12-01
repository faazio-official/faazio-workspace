import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "Sell with us drafts",
  "Half-filled Sell with us applications mirrored from the app: who started, what they typed and where they stopped.",
);

export default function Page() {
  return <PageClient />;
}
