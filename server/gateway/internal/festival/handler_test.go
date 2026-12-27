package festival

import "testing"

func TestValidate(t *testing.T) {
	valid := Festival{Name: "Diwali", StartDate: "2026-11-08", EndDate: "2026-11-10", SurgePaisa: 1500}
	if err := Validate(valid); err != nil {
		t.Fatalf("valid festival rejected: %v", err)
	}
	cases := []Festival{
		{Name: "", StartDate: "2026-11-08", EndDate: "2026-11-10"},
		{Name: "X", StartDate: "08-11-2026", EndDate: "2026-11-10"},
		{Name: "X", StartDate: "2026-11-10", EndDate: "2026-11-08"},
		{Name: "X", StartDate: "2026-11-08", EndDate: "2026-11-10", SurgePaisa: -1},
	}
	for i, c := range cases {
		if err := Validate(c); err == nil {
			t.Errorf("case %d must fail validation", i)
		}
	}
}

func TestValidateWriteRequiresFutureAutoRevert(t *testing.T) {
	base := Festival{Name: "Diwali", StartDate: "2026-11-08", EndDate: "2026-11-10", SurgePaisa: 1500}
	if err := ValidateWrite(base); err == nil {
		t.Fatal("missing autoRevertAt must fail new API writes")
	}
	base.AutoRevertAt = "2026-11-10T23:59:00+05:30"
	if err := ValidateWrite(base); err != nil {
		t.Fatalf("valid autoRevertAt rejected: %v", err)
	}
	base.AutoRevertAt = "2026-11-07T00:00:00+05:30"
	if err := ValidateWrite(base); err == nil {
		t.Fatal("autoRevertAt before startDate must fail")
	}
	base.Phase = "PEAK"
	base.AutoRevertAt = "2026-11-10T23:59:00+05:30"
	if err := ValidateWrite(base); err != nil {
		t.Fatalf("valid phase rejected: %v", err)
	}
	base.Phase = "BOGUS"
	if err := ValidateWrite(base); err == nil {
		t.Fatal("unknown phase must fail")
	}
}
