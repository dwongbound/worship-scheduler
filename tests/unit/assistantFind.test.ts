import { describe, expect, it } from "vitest";
import { dayOf, findChoice, findPerson } from "@/lib/assistant/find";

const people = [
  { id: "1", name: "Sam Lee" },
  { id: "2", name: "Ada Hill" },
  { id: "3", name: "Ada Park" },
];

describe("findPerson", () => {
  it("takes a full name, an id or a first name only one person has", () => {
    expect(findPerson(people, "ada hill").id).toBe("2");
    expect(findPerson(people, "3").id).toBe("3");
    expect(findPerson(people, "Sam").id).toBe("1");
  });
  it("won't guess between two, or invent one", () => {
    expect(() => findPerson(people, "Ada")).toThrow("More than one");
    expect(() => findPerson(people, "Zed")).toThrow("couldn't find Zed");
  });
});

describe("findChoice", () => {
  const views = [["3", "Next 3 months"], ["12", "Next year"]] as const;
  it("matches a key, a label or part of one", () => {
    expect(findChoice(views, "12")[1]).toBe("Next year");
    expect(findChoice(views, "year")[0]).toBe("12");
    expect(findChoice(views, "the next year view")[0]).toBe("12");
  });
  it("names the choices when there's no such one", () => {
    expect(() => findChoice(views, "decade")).toThrow("Next 3 months, Next year");
    expect(() => findChoice(views, "")).toThrow();
  });
});

describe("dayOf", () => {
  it("is that day here, and nothing else", () => {
    expect(dayOf("2027-01-31").getDate()).toBe(31);
    expect(() => dayOf("2027-02-30")).toThrow();
    expect(() => dayOf("soon")).toThrow();
  });
});
