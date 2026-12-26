// settleMDAfterSave (lib/setMd.ts): what an admin's roster save does to the
// set's musical director. prisma is mocked; the eligibility rules themselves
// are lib/md.ts's, covered in md.test.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: { set: { findUnique: vi.fn(), update: vi.fn() } },
}));

import { prisma } from "@/lib/prisma";
import { settleMDAfterSave } from "@/lib/setMd";

const m = (f: unknown) => f as ReturnType<typeof vi.fn>;

/** The set as the db holds it: its MD and who sits where. */
function given(
  set: { requiresMD: boolean; mdUserId: string | null },
  seats: { userId: string; role: string; isMD: boolean }[]
) {
  m(prisma.set.findUnique).mockResolvedValue({
    ...set,
    assignments: seats.map(({ isMD, ...s }, i) => ({
      id: `a${i}`,
      status: "PENDING",
      pendingCoverFromUserId: null,
      user: { isMD },
      ...s,
    })),
  });
}
const savedMD = () => m(prisma.set.update).mock.calls.map(([q]) => q.data.mdUserId);

describe("settleMDAfterSave", () => {
  beforeEach(() => vi.clearAllMocks());

  it("leaves an MD who can still lead alone", async () => {
    given({ requiresMD: true, mdUserId: "u1" }, [
      { userId: "u1", role: "KEYS", isMD: true },
      { userId: "u2", role: "BASS", isMD: true },
    ]);
    await settleMDAfterSave("s1", ["u2"]);
    expect(savedMD()).toEqual([]);
  });

  it("drops an MD who is no longer on the set", async () => {
    given({ requiresMD: false, mdUserId: "gone" }, [
      { userId: "u2", role: "BASS", isMD: true },
    ]);
    await settleMDAfterSave("s1", ["u2"]);
    expect(savedMD()).toEqual([null]);
  });

  it("gives a required set the first newly seated person who can lead", async () => {
    given({ requiresMD: true, mdUserId: "gone" }, [
      { userId: "singer", role: "VOCALS", isMD: true },
      { userId: "u2", role: "BASS", isMD: true },
      { userId: "u3", role: "KEYS", isMD: true },
    ]);
    await settleMDAfterSave("s1", ["singer", "u2", "u3"]);
    expect(savedMD()).toEqual(["u2"]);
  });

  it("never picks someone who was already there", async () => {
    given({ requiresMD: true, mdUserId: null }, [
      { userId: "u1", role: "KEYS", isMD: true },
      { userId: "u2", role: "DRUMS", isMD: false },
    ]);
    await settleMDAfterSave("s1", ["u2"]);
    expect(savedMD()).toEqual([]);
  });

  it("does nothing for a set that's gone", async () => {
    m(prisma.set.findUnique).mockResolvedValue(null);
    await settleMDAfterSave("s1", ["u1"]);
    expect(savedMD()).toEqual([]);
  });
});
