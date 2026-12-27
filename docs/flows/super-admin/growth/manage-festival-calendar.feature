Feature: Create, toggle or delete a festival surge envelope

  Super Admins schedule festival windows that add a surge and an optional platform fee change
  for all districts or one district. A window can be switched on or off, and can be removed
  when the festival is over.

  Background:
    Given I am signed in as a Super Admin
    And I open "Offers & Ads" and choose the "Festival" tab
    When I click the "Calendar Envelopes" tab

  Scenario: Create a festival window
    Given the "New festival window" card is visible
    When I enter a "Window name" such as "Diwali Peak Week"
    And I pick a "Starts" and an "Ends" date
    And I enter a "Festival surge (₹)"
    And I optionally set a "Platform fee override (₹)", a "Phase", a "District code (optional)", "Verticals (comma separated)", an "Auto-revert at" time and an "SDUI campaign ID (optional)"
    And I click "Create window"
    Then I see the toast "Festival window created"
    And the new window appears in the "Calendar windows" table with its surge and scope

  Scenario: Name and dates are required
    Given the "New festival window" form is empty
    When I click "Create window"
    Then I see the error "Name, start and end dates are required."

  Scenario: The end must come after the start
    Given I filled the window name and surge
    When I set "Ends" to a time before "Starts" and click "Create window"
    Then I see the error "The end date must be after the start date."
    And the window is not created

  Scenario: Switch a window off and on
    Given a festival window is listed and its switch reads "Active"
    When I flip the switch next to that window
    Then I see the toast "Window deactivated"
    And the label beside the switch reads "Off"
    When I flip the same switch again
    Then I see the toast "Window activated"
    And the label reads "Active"

  Scenario: Delete a festival window
    Given a festival window is listed
    When I click "Delete" on that row
    Then I see the toast "Window deleted"
    And the window is removed from the table

  Scenario: A wrong-role user cannot open the festival calendar
    Given I am signed in as a Seller or a District Admin
    When I open the "Festival" screen directly
    Then the page refuses access and the calendar is not shown
