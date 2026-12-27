Feature: Draft, edit and publish a versioned tax rule

  Super Admins keep a ledger of levy rules that checkout uses for every order. A rule starts as
  a draft, is checked against the current live rule before publishing, and once published cannot
  be changed again — a new draft must be raised instead.

  Background:
    Given I am signed in as a Super Admin
    And I open "Fees & Tax" and choose the "GST Rates" tab
    When I click the "Tax Rule Ledger" tab

  Scenario: Create a draft rule for a goods category
    Given I click "New draft rule"
    Then a dialog titled "New draft rule" opens
    When I enter a "Vertical", a "Charge type", a "Tax regime", a "Display mode" and a "Rate %"
    And I enter "No-PAN rate %", an "HSN / SAC" such as "996331", a "Legal reference" and an "Effective from" date
    And I switch on "CA confirmed the legal rate" and enter a "Reason"
    And I click "Create draft"
    Then I see the toast "Draft rule created"
    And the new rule appears in the "Tax Rule Ledger" table with the badge "DRAFT"

  Scenario: A goods rule must name its classification code
    Given I click "New draft rule"
    When I leave "HSN / SAC" empty and click "Create draft"
    Then I see the error "Enter the HSN or SAC code for a goods rule."
    And no new row is added to the ledger

  Scenario: Edit an existing draft
    Given a draft rule is listed in the ledger
    When I click "Edit" on that row and change its rate
    And I click "Save draft"
    Then I see the toast "Draft rule updated"
    And the ledger shows the new rate on the same rule identifier

  Scenario: Publishing needs a confirmation reason and a legal sign-off
    Given a draft rule without CA confirmation
    Then its "Publish" button is disabled
    When I switch on "CA confirmed the legal rate" and click "Save draft"
    And I click "Publish" on that row
    Then a confirmation titled "Publish tax rule — before and after" opens showing the live bill next to the proposed bill
    When I leave the reason blank
    Then the "Publish rule" button stays disabled
    When I enter a reason and click "Publish rule"
    Then I see the toast "Rule <identifier> published"
    And the row shows the badge "PUBLISHED" and the label "Immutable"

  Scenario: A published rule cannot be edited
    Given a rule with the badge "PUBLISHED"
    Then that row offers no "Edit" or "Publish" buttons and shows "Immutable" instead

  Scenario: A wrong-role user cannot reach the ledger
    Given I am signed in as a Seller or a District Admin
    When I open the "GST Rates" screen directly
    Then the page refuses access and the ledger is not shown

  Scenario: Leave the ledger without publishing
    Given I opened the "Publish tax rule — before and after" confirmation
    When I cancel or close the confirmation
    Then no rule is published and the draft stays as it was
