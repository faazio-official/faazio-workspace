Feature: View weather usage and create or revert a weather override

  Super Admins watch the weather service budget and can force a rain surge, rider share or
  safety pause for a district or a smaller delivery area. Overrides need an expiry, and an
  active safety pause warns that checkout is paused for the affected area.

  Background:
    Given I am signed in as a Super Admin
    And I open "Fees & Tax" and choose the "GST Rates" tab
    When I click "Weather control"

  Scenario: See weather usage at a glance
    Given the "Weather Control" page is open
    Then I see the figures "Calls this FY", "Calls remaining", "Staleness", "Station coverage" and "Orders impacted (24h)"

  Scenario: Create a surge override for a district
    Given the "New surge override" card is visible
    When I enter a "District code" such as "BLR"
    And I choose a "Mode" of "MANUAL_OVERRIDE"
    And I enter a "Rain fee (₹)", a "Rider share (bps)", an "ETA padding (min)", an "Expires at (required)" time and a "Reason"
    And I click "Save override"
    Then I see the toast "Weather override saved"
    And the override appears under "Active & past overrides" marked "Active" with its fee, rider share and expiry

  Scenario: A district code or delivery cell is required
    Given the "New surge override" form is empty
    When I click "Save override"
    Then I see the error "Enter a district code or an H3 cell."
    And no override is saved

  Scenario: Revert an active override
    Given a weather override is listed as "Active"
    When I click "Revert" on that override
    Then a confirmation titled "Revert this override?" explains surge falls back to the automatic weather checker for that district
    When I click "Revert" in the confirmation
    Then I see the toast "Override reverted"
    And the override is shown as "Ended" and no longer offers "Revert"

  Scenario: Cancel a revert
    Given the "Revert this override?" confirmation is open
    When I click "Cancel"
    Then the override stays "Active"

  Scenario: Force a rain surge on with the manual switch
    Given I click "Manual rain override"
    Then a dialog titled "Manual rain override" opens
    When I enter a "District code", turn on "Force rain surge on" and set "Valid for (minutes)"
    And I click "Apply"
    Then I see the toast "Manual rain override set"

  Scenario: An active safety pause is announced
    Given a "SAFETY_PAUSE" override is active
    Then a warning banner at the top of the page says checkout is paused for the affected area until it expires or is reverted

  Scenario: A wrong-role user cannot control weather overrides
    Given I am signed in as a Seller or a District Admin
    When I open the "Weather Control" screen directly
    Then the page refuses access and the override form is not shown
