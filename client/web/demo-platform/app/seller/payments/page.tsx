import { redirect } from "next/navigation";

// Payments is the Money tab now (ledger, payouts, invoices and the account shortcuts on one screen).
// The old route keeps working by forwarding instead of rendering a second copy.
export default function Page() {
  redirect("/seller/money");
}
