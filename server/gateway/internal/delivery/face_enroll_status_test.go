package delivery

import "testing"

func TestCanEnrolFaceRequiresApprovedStatus(t *testing.T) {
	// Post-approval only (0274): the biometric anchor is captured from an approved identity.
	for _, status := range []string{StatusVerified, StatusActive} {
		if !canEnrolFace(status) {
			t.Errorf("status %s (approved) must be able to enroll a face", status)
		}
	}
	for _, status := range []string{StatusApplied, StatusPendingReview, StatusChangesRequested, StatusRejected, StatusSuspended} {
		if canEnrolFace(status) {
			t.Errorf("status %q (pre-approval/terminated) must not be allowed to enroll a face", status)
		}
	}
}
