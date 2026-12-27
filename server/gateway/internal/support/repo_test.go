package support

import (
	"context"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/testenv"
)

func TestTicketsAndReturns(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	var orderID, userID string
	if err := pool.QueryRow(ctx, `select order_id, user_id from checkout.orders limit 1`).Scan(&orderID, &userID); err != nil {
		t.Fatalf("no seeded order to attach a return to: %v", err)
	}

	tk, err := repo.CreateTicket(ctx, Ticket{UserID: userID, Subject: "Late delivery", Body: "Order arrived late."})
	if err != nil {
		t.Fatalf("CreateTicket: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `delete from support.tickets where ticket_id=$1`, tk.TicketID) })
	if tk.Status != "OPEN" {
		t.Fatalf("ticket status = %q, want OPEN", tk.Status)
	}
	if closed, ok, err := repo.SetTicketStatus(ctx, tk.TicketID, "RESOLVED"); err != nil || !ok || closed.Status != "RESOLVED" {
		t.Fatalf("SetTicketStatus: ok=%v err=%v status=%q", ok, err, closed.Status)
	}

	ret, err := repo.CreateReturn(ctx, Return{OrderID: orderID, UserID: userID, Reason: "Damaged item"})
	if err != nil {
		t.Fatalf("CreateReturn: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `delete from checkout.returns where return_id=$1`, ret.ReturnID) })
	if ret.Status != "REQUESTED" {
		t.Fatalf("return status = %q, want REQUESTED", ret.Status)
	}
	if approved, ok, err := repo.SetReturnStatus(ctx, ret.ReturnID, "APPROVED"); err != nil || !ok || approved.Status != "APPROVED" {
		t.Fatalf("SetReturnStatus: ok=%v err=%v status=%q", ok, err, approved.Status)
	}
	list, err := repo.Returns(ctx, "", userID, "")
	if err != nil || len(list) == 0 {
		t.Fatalf("Returns: err=%v n=%d", err, len(list))
	}
}

func TestReturnApprovalMovesOrderToReturned(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	var orderID, userID, sellerID, prevStatus string
	if err := pool.QueryRow(ctx, `
		select o.order_id, o.user_id, coalesce(v.seller_id,''), o.status::text
		  from checkout.orders o
		  cross join lateral unnest(o.vendor_store_ids) as vid
		  join directory.stores v on v.id = vid
		 where o.status = 'Delivered'
		 limit 1`).Scan(&orderID, &userID, &sellerID, &prevStatus); err != nil {
		t.Fatalf("no delivered order with a vendor seller: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `update checkout.orders set status = $1::order_status where order_id = $2`, prevStatus, orderID)
	})

	ret, err := repo.CreateReturn(ctx, Return{OrderID: orderID, UserID: userID, SellerID: sellerID, Reason: "Wrong item"})
	if err != nil {
		t.Fatalf("CreateReturn: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `delete from checkout.returns where return_id=$1`, ret.ReturnID) })

	scopeSeller, _, _, found, err := repo.ReturnScope(ctx, ret.ReturnID)
	if err != nil || !found {
		t.Fatalf("ReturnScope: found=%v err=%v", found, err)
	}
	if scopeSeller != sellerID {
		t.Fatalf("ReturnScope seller = %q, want %q", scopeSeller, sellerID)
	}

	if approved, ok, err := repo.SetReturnStatus(ctx, ret.ReturnID, "APPROVED"); err != nil || !ok || approved.Status != "APPROVED" {
		t.Fatalf("SetReturnStatus: ok=%v err=%v status=%q", ok, err, approved.Status)
	}
	var status string
	if err := pool.QueryRow(ctx, `select status::text from checkout.orders where order_id=$1`, orderID).Scan(&status); err != nil {
		t.Fatalf("read order status: %v", err)
	}
	if status != "RETURNED" {
		t.Fatalf("order status = %q, want RETURNED after approval", status)
	}

	// A rejection must not touch the order status.
	other, err := repo.CreateReturn(ctx, Return{OrderID: orderID, UserID: userID, SellerID: sellerID, Reason: "Second"})
	if err != nil {
		t.Fatalf("CreateReturn second: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `delete from checkout.returns where return_id=$1`, other.ReturnID) })
	if _, _, err := repo.SetReturnStatus(ctx, other.ReturnID, "REJECTED"); err != nil {
		t.Fatalf("SetReturnStatus rejected: %v", err)
	}
	if err := pool.QueryRow(ctx, `select status::text from checkout.orders where order_id=$1`, orderID).Scan(&status); err != nil {
		t.Fatalf("read order status: %v", err)
	}
	if status != "RETURNED" {
		t.Fatalf("rejection changed order status to %q", status)
	}
}

func TestTicketsStateFilter(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	tk, err := repo.CreateTicket(ctx, Ticket{Subject: "State queue", Body: "Needs a state admin."})
	if err != nil {
		t.Fatalf("CreateTicket: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `delete from support.tickets where ticket_id=$1`, tk.TicketID) })
	if _, err := pool.Exec(ctx, `update support.tickets set state_code='KA' where ticket_id=$1`, tk.TicketID); err != nil {
		t.Fatalf("tag state: %v", err)
	}

	ka, err := repo.Tickets(ctx, "", "", "KA")
	if err != nil {
		t.Fatalf("Tickets KA: %v", err)
	}
	seen := false
	for _, t2 := range ka {
		if t2.TicketID == tk.TicketID {
			if t2.StateCode != "KA" {
				t.Fatalf("state code not projected: %+v", t2)
			}
			seen = true
		}
	}
	if !seen {
		t.Fatal("KA ticket missing from the state queue")
	}
	dl, err := repo.Tickets(ctx, "", "", "DL")
	if err != nil {
		t.Fatalf("Tickets DL: %v", err)
	}
	for _, t2 := range dl {
		if t2.TicketID == tk.TicketID {
			t.Fatal("state filter leaked a KA ticket into DL")
		}
	}
}
