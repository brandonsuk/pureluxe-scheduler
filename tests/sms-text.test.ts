import { describe, expect, it } from "vitest";
import { firstFit, firstName, smsDate, smsTime, toGsm } from "../lib/sms-text";

describe("sms-text", () => {
  it("formats dates short", () => {
    expect(smsDate("2026-12-05")).toBe("Sat 5 Dec");
    expect(smsDate("2027-01-11")).toBe("Mon 11 Jan");
    expect(smsDate("tomorrow")).toBe("tomorrow");
  });
  it("trims seconds", () => expect(smsTime("10:00:00")).toBe("10:00"));
  it("takes the first name", () => {
    expect(firstName("Sarah Jones")).toBe("Sarah");
    expect(firstName("  ")).toBe("");
  });
  it("swaps non-GSM punctuation", () => expect(toGsm("St John’s – 1…")).toBe("St John's - 1..."));
  it("picks the first candidate under 160", () => {
    expect(firstFit("a".repeat(161), "short")).toBe("short");
    expect(firstFit("ok", "short")).toBe("ok");
    expect(firstFit("a".repeat(170), "b".repeat(165))).toBe("b".repeat(165));
  });
});
