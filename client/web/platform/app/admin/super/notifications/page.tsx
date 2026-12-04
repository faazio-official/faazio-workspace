import { pageMetadata } from "@/lib/seo";
import SuperNotifications from "./page.client";

export const metadata = pageMetadata(
  "Notifications",
  "Super Admin review inbox for seller product submissions and resubmissions, plus the notification outbox log.",
);

export default function Page() {
  return <SuperNotifications />;
}
