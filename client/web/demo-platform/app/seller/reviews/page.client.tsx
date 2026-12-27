"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { MessageSquare, Star } from "lucide-react";
import { SellerPageFrame } from "@/components/sellers/frame";
import { EmptyState, PillTabs, Sheet } from "@/components/sellers/kit";
import { replyToSellerReview } from "@/lib/api";
import type { SellerReviewRow } from "@/lib/api";
import { useSellerReviews } from "@/lib/api/hooks";
import { useSellerMutation } from "@/lib/api/useSellerMutation";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

type Tab = "reviews" | "complaints";

export function SellerReviews() {
  const { reviews, loading, reload } = useSellerReviews();
  const [tab, setTab] = useState<Tab>("reviews");
  const [q, setQ] = useState("");
  const [stars, setStars] = useState<number | null>(null);
  const [target, setTarget] = useState<SellerReviewRow | null>(null);
  const [reply, setReply] = useState("");

  const replySave = useSellerMutation(
    (_id: string, text: string) => replyToSellerReview(target!.id, text),
    {
      success: "Reply published",
      errorTitle: "Could not publish the reply",
      onSuccess: () => {
        setTarget(null);
        reload();
      },
    },
  );

  const average = reviews.length ? reviews.reduce((t, r) => t + r.rating, 0) / reviews.length : 0;
  const complaints = useMemo(() => reviews.filter((r) => r.rating <= 2), [reviews]);
  const pool = tab === "complaints" ? complaints : reviews;
  const list = pool
    .filter((r) => !stars || r.rating === stars)
    .filter((r) => r.userName.toLowerCase().includes(q.trim().toLowerCase()));
  const breakdown = [5, 4, 3, 2, 1].map((star) => ({
    star,
    count: reviews.filter((r) => r.rating === star).length,
  }));

  return (
    <SellerPageFrame title="Reviews" back>
      <PillTabs
        tabs={[
          { key: "reviews", label: "Reviews", count: reviews.length },
          { key: "complaints", label: "Complaints", count: complaints.length },
        ]}
        value={tab}
        onChange={setTab}
      />

      {tab === "complaints" && complaints.length === 0 ? (
        <div className="pt-8">
          <EmptyState icon={<Star className="h-12 w-12" strokeWidth={1.2} />} text="No low-rated reviews yet." />
        </div>
      ) : (
        <div className="space-y-3 pt-3">
          <Link href="/seller/analytics" className="flex items-center gap-3 rounded-xl border border-border bg-card p-3">
            <span className="rounded-md bg-success px-1.5 py-0.5 text-xs font-bold tabular-nums text-primary-foreground">
              {reviews.length ? `${average.toFixed(1)}★` : "—"}
            </span>
            <span className="min-w-0 flex-1 text-xs">
              <b>
                {reviews.length
                  ? `${average.toFixed(1)} average · ${reviews.length} ratings`
                  : "No ratings yet"}
              </b>
              <br />
              <span className="text-muted-foreground">From shop ratings and reviews</span>
            </span>
            <span className="hidden shrink-0 items-center gap-1 text-[10px] text-muted-foreground min-[400px]:flex">
              {breakdown.map((row) => (
                <span key={row.star} className="flex items-center gap-0.5 tabular-nums">
                  {row.star}
                  <Star className="h-2.5 w-2.5 fill-warning text-warning" />
                </span>
              ))}
            </span>
          </Link>

          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search by customer name"
            className="min-h-11 w-full rounded-xl border border-border bg-card px-3 text-sm outline-none focus:border-info"
          />

          <div className="no-scrollbar flex gap-2 overflow-x-auto">
            {[5, 4, 3, 2, 1].map((n) => (
              <button
                key={n}
                onClick={() => setStars(stars === n ? null : n)}
                className={cn(
                  "flex min-h-9 shrink-0 items-center gap-1 rounded-full border px-3 text-xs tabular-nums",
                  stars === n ? "border-foreground bg-foreground text-background" : "border-border bg-card",
                )}
              >
                {n}
                <Star className="h-3 w-3" />
              </button>
            ))}
          </div>

          <p className="pt-1 text-sm font-bold">Reviews ({list.length})</p>

          {loading && reviews.length === 0 ? (
            <div className="space-y-3">
              {[0, 1].map((i) => (
                <div key={i} className="h-24 animate-pulse rounded-2xl bg-muted" />
              ))}
            </div>
          ) : list.length === 0 ? (
            <EmptyState text={q || stars ? "No reviews match that filter" : "No reviews yet"} />
          ) : (
            list.map((rv) => (
              <div key={rv.id} className="rounded-2xl border border-border bg-card p-4">
                <div className="flex items-center gap-2">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-bold">
                    {(rv.userName || "?").slice(0, 1).toUpperCase()}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-bold">{rv.userName || "Customer"}</p>
                    <p className="text-[10px] text-muted-foreground">
                      {formatDateTime(rv.createdAt)} · {rv.storeName}
                    </p>
                  </div>
                  <span
                    className={cn(
                      "rounded px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-primary-foreground",
                      rv.rating >= 4 ? "bg-success" : "bg-warning",
                    )}
                  >
                    {rv.rating}★
                  </span>
                </div>

                {rv.hidden ? (
                  <p className="mt-2 text-[10px] font-semibold text-brand">Hidden by admin moderation</p>
                ) : rv.comment ? (
                  <p className="mt-2 text-sm">{rv.comment}</p>
                ) : null}

                {rv.reply ? (
                  <p className="mt-2 rounded-lg bg-muted p-2 text-xs">
                    <b>Your reply:</b> {rv.reply}
                    {rv.repliedAt ? (
                      <span className="ml-1 text-[10px] text-muted-foreground">{formatDateTime(rv.repliedAt)}</span>
                    ) : null}
                  </p>
                ) : (
                  <button
                    onClick={() => {
                      setTarget(rv);
                      setReply("");
                    }}
                    className="mt-2 inline-flex min-h-9 items-center gap-1 text-xs font-semibold text-info"
                  >
                    <MessageSquare className="h-3.5 w-3.5" /> Reply
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      )}

      <Sheet
        open={target !== null}
        onClose={() => setTarget(null)}
        title="Reply to review"
        footer={
          <button
            disabled={!reply.trim() || replySave.pending}
            onClick={() => {
              if (!target || !reply.trim()) return;
              void replySave.run(target.id, reply.trim());
            }}
            className="min-h-11 w-full rounded-xl bg-foreground px-4 text-sm font-semibold text-background disabled:opacity-40"
          >
            {replySave.pending ? "Publishing…" : "Post reply"}
          </button>
        }
      >
        {target && <p className="mb-2 rounded-lg bg-muted p-2 text-xs">{target.comment || `${target.rating}★ rating`}</p>}
        <textarea
          value={reply}
          onChange={(e) => setReply(e.target.value)}
          rows={4}
          placeholder="Thank the shopper, or say what you will fix…"
          className="w-full rounded-xl border border-border p-3 text-sm outline-none focus:border-info"
        />
      </Sheet>
    </SellerPageFrame>
  );
}

export default SellerReviews;
