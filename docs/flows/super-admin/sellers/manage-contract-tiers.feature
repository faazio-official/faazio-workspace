Feature: Create a contract tier or assign a seller with auto-revert

  Super Admins define standard commercial tiers for sellers and can place a single seller on a
  time-boxed override of a tier. When the override's expiry passes, the seller automatically
  returns to the base tier. Every change is previewed with a before-and-after bill first.

  Background:
    Given I am signed in as a Super Admin
    And I open "Sellers" and click "Contract tiers"

  Scenario: Create a standard contract tier
    Given the "Contract Tiers" page is open
    When I click "New tier"
    And I enter a "Tier code" and a "Name" in the "Contract tier" dialog
    And I set "Commission (bps)", "Zero commission below (₹)", "Closing fee (₹)", "Payment gateway fee (bps)" and "Payout cycle (days)"
    And I optionally pick a "Vertical" and fill "Description", "Rate card version" and "Settlement terms"
    When I click "Preview diff"
    Then a confirmation titled "Tier change — before and after" shows the current bill next to the proposed bill
    When I click "Looks right" and click "Save tier"
    Then I see the toast "Contract tier saved"
    And the tier appears in the "Tiers" table with its commission, closing fee and payout cycle

  Scenario: Tier code and name are required
    Given the "Contract tier" dialog is open
    When I leave "Tier code" or "Name" empty and click "Save tier"
    Then I see the error "Tier code and name are required."
    And no tier is created

  Scenario: Edit an existing tier
    Given a tier is listed in the "Tiers" table
    When I click "Edit" on that row and change its commission
    And I confirm the "Tier change — before and after" preview
    Then I see the toast "Contract tier saved"
    And the updated commission is shown on that tier

  Scenario: Assign a seller to a tier with an expiry
    Given the "Contract Tiers" page is open
    When I click "Assign seller"
    Then a dialog titled "Assign a seller to a tier" opens
    When I enter a "Seller ID", choose a "Tier", set an "Effective from" date and an "Expires at (auto-revert)" time and enter a "Reason"
    And I click "Preview diff"
    Then a confirmation titled "Assignment change — before and after" shows the before and after bill
    When I click "Looks right" and click "Save assignment"
    Then I see the toast "Contract assignment saved — it reverts automatically when it expires."
    And the assignment appears in the "Seller assignments" table as "Active · auto-reverts"

  Scenario: Missing choice is refused
    Given the "Assign a seller to a tier" dialog is open
    When I leave the "Tier" empty and click "Preview diff"
    Then I see the error "Pick a tier for the assignment."
    When I pick a tier but leave "Seller ID" empty and click "Save assignment"
    Then I see the error "Seller and tier are required."
    And no assignment is saved

  Scenario: An expired override returns the seller to the base tier
    Given a seller has an assignment whose "Expires at (auto-revert)" time has passed
    Then the seller's bill uses the base tier again automatically
    And the assignment no longer shows as active

  Scenario: A wrong-role user cannot manage contract tiers
    Given I am signed in as a Seller or a District Admin
    When I open the "Contract tiers" screen directly
    Then the page refuses access and no tier or assignment is shown

  Scenario: Public pages never reveal internal notes
    Given anyone opens the public seller plans page
    Then the tiers listed there never include internal reasons, notes or who made the change
