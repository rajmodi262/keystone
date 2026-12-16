import { describe, it, expect } from "vitest";
import { extractClaims, inferTopic, sameSubject } from "@/lib/claims";

describe("extractClaims", () => {
  it("pulls value + unit pairs", () => {
    const c = extractClaims("shall achieve 30 MPa at 28 days; slump 75 mm.");
    expect(c.find((x) => x.unitKey === "mpa")?.value).toBe(30);
    expect(c.some((x) => x.unitKey === "mm" && x.value === 75)).toBe(true);
  });

  it("normalizes fire-rating time units", () => {
    const c = extractClaims("provide a 2 hour fire rating");
    expect(c[0].unitKey).toBe("hr");
    expect(c[0].value).toBe(2);
  });

  it("infers topics", () => {
    expect(inferTopic("mpa", "concrete compressive strength")).toMatch(/concrete/i);
    expect(inferTopic("hr", "fire rating")).toMatch(/fire/i);
  });
});

describe("sameSubject", () => {
  const same = (a: string, b: string) => sameSubject(extractClaims(a)[0], extractClaims(b)[0]);

  it.each([
    ["All structural concrete shall achieve 30 MPa at 28 days.", "Concrete compressive strength 25 MPa unless noted."],
    ["Provide a 2 hour fire rating.", "Fire rating: 1 hour."],
    ["Use 30 MPa concrete.", "Concrete strength shall be 25 MPa."],
  ])("compares values about the same thing: %s / %s", (a, b) => {
    expect(same(a, b)).toBe(true);
  });

  it.each([
    ["Drain pipe 50 mm.", "Partition wall thickness 200 mm."],
    ["Concrete strength 30 MPa.", "Steel yield strength 400 MPa."],
    ["Pipe 50 mm. Wall by others.", "Wall 200 mm. Pipe by others."],
  ])("ignores values about different things: %s / %s", (a, b) => {
    expect(same(a, b)).toBe(false);
  });
});
