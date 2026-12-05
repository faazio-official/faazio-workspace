import { describe, expect, it } from "vitest";
import { clockFromParts, formatClock12, minuteOptions, parseClock } from "@/lib/clock12";

describe("selling-window clock", () => {
  it("reads a 24-hour clock in 12-hour terms", () => {
    expect(parseClock("07:00")).toEqual({ hour12: 7, minute: 0, meridiem: "AM" });
    expect(parseClock("16:30")).toEqual({ hour12: 4, minute: 30, meridiem: "PM" });
    expect(parseClock("00:00")).toEqual({ hour12: 12, minute: 0, meridiem: "AM" });
    expect(parseClock("12:00")).toEqual({ hour12: 12, minute: 0, meridiem: "PM" });
  });

  it("rejects anything that is not a valid 24-hour clock", () => {
    expect(parseClock("24:00")).toBeNull();
    expect(parseClock("7:00")).toBeNull();
    expect(parseClock("07:60")).toBeNull();
    expect(parseClock("")).toBeNull();
  });

  it("writes the stored 24-hour form, with 12 AM = 00:00 and 12 PM = 12:00", () => {
    expect(clockFromParts({ hour12: 12, minute: 0, meridiem: "AM" })).toBe("00:00");
    expect(clockFromParts({ hour12: 12, minute: 0, meridiem: "PM" })).toBe("12:00");
    expect(clockFromParts({ hour12: 4, minute: 30, meridiem: "PM" })).toBe("16:30");
    expect(clockFromParts({ hour12: 7, minute: 5, meridiem: "AM" })).toBe("07:05");
  });

  it("round-trips every stored clock unchanged", () => {
    for (let hour = 0; hour < 24; hour += 1) {
      for (const minute of [0, 7, 30, 59]) {
        const clock = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
        const parts = parseClock(clock);
        expect(parts).not.toBeNull();
        expect(clockFromParts(parts!)).toBe(clock);
      }
    }
  });

  it("shows the window in 12-hour terms and keeps an overnight pair as stored", () => {
    expect(formatClock12("16:00")).toBe("4:00 PM");
    expect(formatClock12("07:05")).toBe("7:05 AM");
    expect(formatClock12("")).toBe("");
    // 22:00–02:00 is an overnight window; both ends keep their meaning after a round trip.
    expect(formatClock12("22:00")).toBe("10:00 PM");
    expect(formatClock12("02:00")).toBe("2:00 AM");
  });

  it("offers 5-minute steps and keeps a stored off-step minute", () => {
    expect(minuteOptions(30)).toEqual([0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]);
    expect(minuteOptions(7)).toEqual([0, 5, 7, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]);
  });
});
