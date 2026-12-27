Feature: Approve, reject, kill an offer or save discount caps

  Super Admins review the offers that sellers submit for their stores. Each offer shows how its
  cost is split between seller and platform, how much of its budget is used, and whether it is
  live. Super Admins also set the platform-wide ceiling for single and combined discounts.

  Background:
    Given I am signed in as a Super Admin
    And I open "Offers & Ads" and choose the "Festival" tab
    When I click the "Store Offers Governance" tab

  Scenario: Approve a store offer waiting for review
    Given a seller offer is listed with the badge "PENDING_REVIEW"
    When I click "Approve" on that row
    Then I see the toast "Offer approved"
    And the row shows the badge "ACTIVE" and offers a "Kill" button

  Scenario: Reject a store offer waiting for review
    Given a seller offer is listed with the badge "PENDING_REVIEW"
    When I click "Reject" on that row
    Then I see the toast "Offer rejected"
    And the row shows the badge "REJECTED" and can no longer be approved or killed

  Scenario: Kill a live offer
    Given a seller offer is listed with the badge "ACTIVE"
    When I click "Kill" on that row
    Then I see the toast "Offer killed"
    And the row shows the badge "KILLED" and checkout stops applying that discount

  Scenario: Save global discount caps
    Given the "Global discount caps" card is visible
    When I set "Max single-offer discount %" to 30 and "Max combined discount %" to 40
    And I click "Save caps"
    Then I see the toast "Offer policy saved"
    And the card shows the last updated time and who changed it

  Scenario: The combined cap cannot be lower than the single-offer cap
    Given the "Global discount caps" card is visible
    When I set "Max single-offer discount %" to 50 and "Max combined discount %" to 30
    And I click "Save caps"
    Then I see the error "Enter caps where the combined cap is at least the single-offer cap."
    And the saved caps do not change

  Scenario: No seller offers yet
    Given no seller has submitted a store offer
    Then the page shows "No store offers yet" with the hint that seller offers appear here for approval

  Scenario: A wrong-role user cannot govern store offers
    Given I am signed in as a Seller
    When I open the admin "Festival" screen directly
    Then the page refuses access and the seller sees only their own offers screen

  Scenario: A killed or rejected offer leaves the seller's live list
    Given a seller offer was just killed or rejected
    When the seller opens "Offers" in their portal
    Then the offer no longer shows as live
