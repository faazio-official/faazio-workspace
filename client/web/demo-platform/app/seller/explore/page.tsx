import { redirect } from "next/navigation";

// "Explore more" is retired: its tile grid became the operations list on the Money tab, and every
// console screen now lives under Orders, Shop or Money. Old links land on Money.
export default function Page() {
  redirect("/seller/money");
}
