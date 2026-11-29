import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "App layout",
  "Edit the customer app's section rails and product picks, then publish.",
);

export default function Page() {
  return <PageClient />;
}