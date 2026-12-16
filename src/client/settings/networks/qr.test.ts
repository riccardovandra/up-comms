import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { qrCode, qrPath } from "./qr.ts";

const drawn = (text: string) =>
  qrCode(text).map((row) => row.map((dark) => (dark ? "#" : ".")).join(""));

// Both codes below were read back by an independent decoder (macOS CoreImage).
it("draws a short code", () => {
  expect(drawn("s2-fixture")).toEqual(
    `
#######...#.#.#######
#.....#.#.#.#.#.....#
#.###.#.#.##..#.###.#
#.###.#.....#.#.###.#
#.###.#.#####.#.###.#
#.....#.###...#.....#
#######.#.#.#.#######
........#............
##.#..##..###.###.##.
###.#....#.#....##..#
.###..#.####..##...##
.####..#.#..#.##.....
.##.#####.##.#.##...#
........###.......###
#######.##.##.###.##.
#.....#..#.....#...##
#.###.#..##.##..#..#.
#.###.#.#.#...#.##.##
#.###.#..###.####...#
#.....#.##.##...#....
#######.###......#.#.`
      .trim()
      .split("\n"),
  );
});

it("draws one as long as WhatsApp's", () => {
  const code = qrCode(`2@${"aB3/+=,".repeat(40)}`);
  expect(code).toHaveLength(61);
  const hash = createHash("sha256").update(JSON.stringify(code)).digest("hex");
  expect(hash.slice(0, 16)).toBe("b9a9d380f5873c36");
});

it("takes what a code can hold and no more", () => {
  expect(qrCode("x".repeat(2953))).toHaveLength(177);
  expect(() => qrCode("x".repeat(2954))).toThrow(RangeError);
});

it("makes one path of the dark modules", () => {
  expect(qrPath([[true, false], [false, true]])).toBe("M0 0h1v1h-1zM1 1h1v1h-1z");
});
