import { redirect } from "next/navigation";

/** `/admin/super` is the shell's home link — land on the catalog board, the Super Admin's main job. */
export default function Page() {
  redirect("/admin/super/products");
}
