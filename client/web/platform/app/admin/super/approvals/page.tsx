import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "Approvals",
  "The maker-checker queue for actions a delegated admin cannot settle alone.",
);

export default function Page() {
  return <PageClient />;
}
