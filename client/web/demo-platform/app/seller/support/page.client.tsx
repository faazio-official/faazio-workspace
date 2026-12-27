"use client";
import { useState } from "react";
import { toast } from "sonner";
import { LifeBuoy } from "lucide-react";
import { Card, TextField, EmptyState, PrimaryButton } from "@/components/sellers/kit";
import { SellerPageFrame } from "@/components/sellers/frame";
import { createSellerSupportTicket } from "@/lib/api";
import { useSellerSupportTickets } from "@/lib/api/hooks";
import { useSellerMutation } from "@/lib/api/useSellerMutation";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

const STATUS_TONE: Record<string, string> = {
  OPEN: "bg-info-soft text-info",
  IN_PROGRESS: "bg-warning-soft text-warning",
  RESOLVED: "bg-success-soft text-success",
  CLOSED: "bg-muted text-muted-foreground",
};

function SellerSupport() {
  const { tickets, loading, reload } = useSellerSupportTickets();
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const canSubmit = subject.trim().length >= 4 && body.trim().length >= 8;

  const submit = useSellerMutation(
    (input: { subject: string; body: string }) => createSellerSupportTicket(input),
    {
      success: "Ticket raised",
      errorTitle: "Could not raise the ticket",
      onSuccess: () => {
        setSubject("");
        setBody("");
        reload();
      },
    },
  );

  return (
    <SellerPageFrame title="Support" sub="Help" back>
      <Card>
        <p className="text-sm font-bold">Raise a ticket</p>
        <p className="text-[10px] text-muted-foreground">Partner support replies inside working hours.</p>
        <TextField label="Subject" value={subject} onChange={setSubject} />
        <label className="block py-2">
          <span className="mb-1 block text-xs font-medium text-muted-foreground">What happened?</span>
          <textarea
            rows={4}
            maxLength={2000}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            className="w-full rounded-xl border border-border bg-card px-3 py-2.5 text-sm outline-none focus:border-info"
          />
        </label>
        <PrimaryButton
          disabled={!canSubmit || submit.pending}
          onClick={() => {
            if (!canSubmit) return;
            void submit.run({ subject: subject.trim(), body: body.trim() });
          }}
        >
          {submit.pending ? "Submitting…" : "Submit ticket"}
        </PrimaryButton>
      </Card>

      <p className="pt-2 text-sm font-bold">My tickets</p>
      {loading ? (
        <div className="h-24 animate-pulse rounded-2xl bg-muted" aria-hidden />
      ) : tickets.length === 0 ? (
        <EmptyState
          icon={<LifeBuoy className="h-12 w-12" strokeWidth={1.2} />}
          text="Raise a ticket and it will appear here with its status"
        />
      ) : (
        tickets.map((ticket) => (
          <div key={ticket.ticketId} className="rounded-2xl border border-border bg-card p-4">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold">{ticket.ticketId}</span>
              <span
                className={cn(
                  "rounded px-1.5 py-0.5 text-[9px] font-bold uppercase",
                  STATUS_TONE[ticket.status] ?? "bg-muted text-muted-foreground",
                )}
              >
                {ticket.status.replace("_", " ")}
              </span>
              <span className="ml-auto shrink-0 text-[10px] text-muted-foreground">
                {formatDateTime(ticket.createdAt)}
              </span>
            </div>
            <p className="mt-2 text-sm font-semibold">{ticket.subject}</p>
            <p className="mt-1 whitespace-pre-wrap text-xs text-muted-foreground">{ticket.body}</p>
          </div>
        ))
      )}
    </SellerPageFrame>
  );
}

export default SellerSupport;
