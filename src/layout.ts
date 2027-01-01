export const PITCH = 1.905; // Standard 19.05 mm MX spacing

export interface KeyDef {
  meshName: string;
  x: number; // center in world units, within the row's period
  z: number; // center in world units
  w: number; // width in units (u)
  d: number; // depth in units (u)
  dark: number; // 0 = warm white PBT, 1 = charcoal black PBT
  top: string;
  sub?: string;
  align: "tl" | "c";
  period: number; // horizontal repeat period of this key's row (world units)
}

interface RowKey {
  meshName: string;
  w: number;
  d: number;
  dark: number;
  top: string;
  sub?: string;
  align: "tl" | "c";
}

const k = (
  meshName: string,
  w: number,
  dark: number,
  top: string,
  sub?: string,
  align: "tl" | "c" = "tl",
  d = 1
): RowKey => ({ meshName, w, d, dark, top, sub, align });

// Full ANSI 104 set, packed tightly: no gaps between the F-row and the main block,
// and none between the alpha block, nav cluster and numpad. Rows that share a tall
// numpad key (+ / Enter) are kept the same length by moving a few keys, so every
// row repeats seamlessly with only the normal tiny keycap spacing.
export function buildPacked104(): { keys: KeyDef[]; tileH: number } {
  const f = ["F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12"];
  const row0: RowKey[] = [
    k("R1_1u", 1, 1, "Esc", undefined, "c"),
    ...f.slice(0, 4).map((t) => k("R1_1u", 1, 0, t, undefined, "c")),
    ...f.slice(4, 8).map((t) => k("R1_1u", 1, 1, t, undefined, "c")),
    ...f.slice(8, 12).map((t) => k("R1_1u", 1, 0, t, undefined, "c")),
    k("R1_1u", 1, 1, "PrtSc", undefined, "c"),
    k("R1_1u", 1, 1, "ScrLk", undefined, "c"),
    k("R4_1u", 1, 0, ".", "Del"),
  ];

  const nums: [string, string][] = [
    ["~", "`"], ["!", "1"], ["@", "2"], ["#", "3"], ["$", "4"], ["%", "5"],
    ["^", "6"], ["&", "7"], ["*", "8"], ["(", "9"], [")", "0"], ["_", "-"], ["+", "="],
  ];
  const row1: RowKey[] = [
    ...nums.map(([t, s]) => k("R1_1u", 1, 0, t, s)),
    k("R1_2u", 2, 1, "Backspace", undefined, "c"),
    k("R1_1u", 1, 1, "Ins", undefined, "c"),
    k("R1_1u", 1, 1, "Home", undefined, "c"),
    k("R1_1u", 1, 1, "PgUp", undefined, "c"),
    k("R1_1u", 1, 1, "Num", undefined, "c"),
    k("R1_1u", 1, 1, "/", undefined, "c"),
    k("R1_1u", 1, 1, "*", undefined, "c"),
    k("R1_1u", 1, 1, "−", undefined, "c"),
  ];

  // "\\" moved from row 2 to row 3 so rows 2 and 3 (shared tall "+") are both 20.5u
  const row2: RowKey[] = [
    k("R2_1.5u", 1.5, 1, "Tab", undefined, "c"),
    ...["Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P"].map((t) => k("R2_1u", 1, 0, t)),
    k("R2_1u", 1, 0, "{", "["),
    k("R2_1u", 1, 0, "}", "]"),
    k("R2_1u", 1, 1, "Del", undefined, "c"),
    k("R2_1u", 1, 1, "End", undefined, "c"),
    k("R2_1u", 1, 1, "PgDn", undefined, "c"),
    k("R2_1u", 1, 0, "7", "Home"),
    k("R2_1u", 1, 0, "8", "↑"),
    k("R2_1u", 1, 0, "9", "PgUp"),
    k("R2-R3_1u", 1, 1, "+", undefined, "c", 2),
  ];

  const row3: RowKey[] = [
    k("R3_1.75u", 1.75, 1, "Caps Lock", undefined, "c"),
    ...["A", "S", "D", "F", "G", "H", "J", "K", "L"].map((t) =>
      k(t === "F" || t === "J" ? "R3_1u_Barred" : "R3_1u", 1, 0, t)
    ),
    k("R3_1u", 1, 0, ":", ";"),
    k("R3_1u", 1, 0, '"', "'"),
    k("R3_2.25u", 2.25, 1, "Enter", undefined, "c"),
    k("R2_1.5u", 1.5, 1, "|", "\\"),
    k("R3_1u", 1, 0, "4", "←"),
    k("R3_1u_Barred", 1, 0, "5"),
    k("R3_1u", 1, 0, "6", "→"),
  ];

  // "Pause" moved from the F-row to row 4 so rows 4 and 5 (shared tall Enter) are both 21u
  const row4: RowKey[] = [
    k("R4_2.25u", 2.25, 1, "Shift", undefined, "c"),
    ...["Z", "X", "C", "V", "B", "N", "M"].map((t) => k("R4_1u", 1, 0, t)),
    k("R4_1u", 1, 0, "<", ","),
    k("R4_1u", 1, 0, ">", "."),
    k("R4_1u", 1, 0, "?", "/"),
    k("R4_2.75u", 2.75, 1, "Shift", undefined, "c"),
    k("R4_1u", 1, 1, "↑", undefined, "c"),
    k("R1_1u", 1, 1, "Pause", undefined, "c"),
    k("R4_1u", 1, 0, "1", "End"),
    k("R4_1u", 1, 0, "2", "↓"),
    k("R4_1u", 1, 0, "3", "PgDn"),
    k("R4-R4_1u", 1, 1, "Enter", undefined, "c", 2),
  ];

  const row5: RowKey[] = [
    k("R4_1.25u", 1.25, 1, "Ctrl", undefined, "c"),
    k("R4_1.25u", 1.25, 1, "Win", undefined, "c"),
    k("R4_1.25u", 1.25, 1, "Alt", undefined, "c"),
    k("Convex_6.25u", 6.25, 0, "", undefined, "c"),
    k("R4_1.25u", 1.25, 1, "Alt", undefined, "c"),
    k("R4_1.25u", 1.25, 1, "Win", undefined, "c"),
    k("R4_1.25u", 1.25, 1, "Menu", undefined, "c"),
    k("R4_1.25u", 1.25, 1, "Ctrl", undefined, "c"),
    k("R4_1u", 1, 1, "←", undefined, "c"),
    k("R4_1u", 1, 1, "↓", undefined, "c"),
    k("R4_1u", 1, 1, "→", undefined, "c"),
    k("R4_2u", 2, 0, "0", "Ins"),
  ];

  const keys: KeyDef[] = [];
  const placeRow = (row: RowKey[], rowIndex: number, periodU: number) => {
    let cursor = 0;
    for (const r of row) {
      keys.push({
        meshName: r.meshName,
        x: (cursor + r.w * 0.5) * PITCH,
        z: (rowIndex + r.d * 0.5) * PITCH,
        w: r.w,
        d: r.d,
        dark: 1, // All keycaps: charcoal satin with white legends
        top: r.top,
        sub: r.sub,
        align: r.align,
        period: periodU * PITCH,
      });
      cursor += r.w;
    }
    return cursor;
  };

  const w0 = placeRow(row0, 0, 16);
  const w1 = placeRow(row1, 1, 22);
  const w2 = placeRow(row2, 2, 20.5);
  const w3 = placeRow(row3, 3, 20.5);
  const w4 = placeRow(row4, 4, 21);
  const w5 = placeRow(row5, 5, 21);
  console.info("row widths (u):", w0, w1, w2, w3, w4, w5, "keys:", keys.length);

  return { keys, tileH: 6 * PITCH };
}
