export const PITCH = 1.905; // Standard 19.05 mm MX spacing

export interface KeyDef {
  meshName: string;
  x: number; // center in units (u)
  z: number; // center in units (u)
  w: number; // width in units (u)
  d: number; // depth in units (u)
  dark: number; // 0 = warm white PBT, 1 = charcoal black PBT
  top: string;
  sub?: string;
  align: "tl" | "c";
}

export function buildAnsi104(): { keys: KeyDef[]; tileW: number; tileH: number; pad: number } {
  const keys: KeyDef[] = [];
  const add = (
    meshName: string,
    xLeft: number,
    zTop: number,
    w: number,
    d: number,
    dark: number,
    top: string,
    sub?: string,
    align: "tl" | "c" = "tl"
  ) => {
    keys.push({
      meshName,
      x: xLeft + w * 0.5,
      z: zTop + d * 0.5,
      w,
      d,
      dark,
      top,
      sub,
      align,
    });
  };

  const navX = 15.35;
  const numX = 18.7;

  // Row 0: F-row (R1)
  add("R1_1u", 0, 0, 1, 1, 1, "Esc", undefined, "c");
  const fKeys = ["F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12"];
  for (let i = 0; i < 4; i++) add("R1_1u", 2 + i, 0, 1, 1, 0, fKeys[i], undefined, "c");
  for (let i = 0; i < 4; i++) add("R1_1u", 6.5 + i, 0, 1, 1, 1, fKeys[4 + i], undefined, "c");
  for (let i = 0; i < 4; i++) add("R1_1u", 11 + i, 0, 1, 1, 0, fKeys[8 + i], undefined, "c");
  add("R1_1u", navX, 0, 1, 1, 1, "PrtSc", undefined, "c");
  add("R1_1u", navX + 1, 0, 1, 1, 1, "ScrLk", undefined, "c");
  add("R1_1u", navX + 2, 0, 1, 1, 1, "Pause", undefined, "c");

  // Row 1: Number row (R1)
  const r1 = 1.25;
  const nums: [string, string][] = [
    ["~", "`"], ["!", "1"], ["@", "2"], ["#", "3"], ["$", "4"], ["%", "5"],
    ["^", "6"], ["&", "7"], ["*", "8"], ["(", "9"], [")", "0"], ["_", "-"], ["+", "="],
  ];
  for (let i = 0; i < nums.length; i++) {
    add("R1_1u", i, r1, 1, 1, 0, nums[i][0], nums[i][1], "tl");
  }
  add("R1_2u", 13, r1, 2, 1, 1, "Backspace", undefined, "c");
  add("R1_1u", navX, r1, 1, 1, 1, "Ins", undefined, "c");
  add("R1_1u", navX + 1, r1, 1, 1, 1, "Home", undefined, "c");
  add("R1_1u", navX + 2, r1, 1, 1, 1, "PgUp", undefined, "c");
  add("R1_1u", numX, r1, 1, 1, 1, "Num", undefined, "c");
  add("R1_1u", numX + 1, r1, 1, 1, 1, "/", undefined, "c");
  add("R1_1u", numX + 2, r1, 1, 1, 1, "*", undefined, "c");
  add("R1_1u", numX + 3, r1, 1, 1, 1, "−", undefined, "c");

  // Row 2: QWERTY (R2)
  const r2 = 2.25;
  add("R2_1.5u", 0, r2, 1.5, 1, 1, "Tab", undefined, "c");
  const qRow = ["Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P"];
  for (let i = 0; i < qRow.length; i++) add("R2_1u", 1.5 + i, r2, 1, 1, 0, qRow[i], undefined, "tl");
  add("R2_1u", 11.5, r2, 1, 1, 0, "{", "[", "tl");
  add("R2_1u", 12.5, r2, 1, 1, 0, "}", "]", "tl");
  add("R2_1.5u", 13.5, r2, 1.5, 1, 1, "|", "\\", "tl");
  add("R2_1u", navX, r2, 1, 1, 1, "Del", undefined, "c");
  add("R2_1u", navX + 1, r2, 1, 1, 1, "End", undefined, "c");
  add("R2_1u", navX + 2, r2, 1, 1, 1, "PgDn", undefined, "c");
  add("R2_1u", numX, r2, 1, 1, 0, "7", "Home", "tl");
  add("R2_1u", numX + 1, r2, 1, 1, 0, "8", "↑", "tl");
  add("R2_1u", numX + 2, r2, 1, 1, 0, "9", "PgUp", "tl");
  add("R2-R3_1u", numX + 3, r2, 1, 2, 1, "+", undefined, "c");

  // Row 3: ASDF (R3)
  const r3 = 3.25;
  add("R3_1.75u", 0, r3, 1.75, 1, 1, "Caps Lock", undefined, "c");
  const aRow = ["A", "S", "D", "F", "G", "H", "J", "K", "L"];
  for (let i = 0; i < aRow.length; i++) {
    const ch = aRow[i];
    add(ch === "F" || ch === "J" ? "R3_1u_Barred" : "R3_1u", 1.75 + i, r3, 1, 1, 0, ch, undefined, "tl");
  }
  add("R3_1u", 10.75, r3, 1, 1, 0, ":", ";", "tl");
  add("R3_1u", 11.75, r3, 1, 1, 0, '"', "'", "tl");
  add("R3_2.25u", 12.75, r3, 2.25, 1, 1, "Enter", undefined, "c");
  add("R3_1u", numX, r3, 1, 1, 0, "4", "←", "tl");
  add("R3_1u_Barred", numX + 1, r3, 1, 1, 0, "5", undefined, "tl");
  add("R3_1u", numX + 2, r3, 1, 1, 0, "6", "→", "tl");

  // Row 4: ZXCV (R4)
  const r4 = 4.25;
  add("R4_2.25u", 0, r4, 2.25, 1, 1, "Shift", undefined, "c");
  const zRow = ["Z", "X", "C", "V", "B", "N", "M"];
  for (let i = 0; i < zRow.length; i++) add("R4_1u", 2.25 + i, r4, 1, 1, 0, zRow[i], undefined, "tl");
  add("R4_1u", 9.25, r4, 1, 1, 0, "<", ",", "tl");
  add("R4_1u", 10.25, r4, 1, 1, 0, ">", ".", "tl");
  add("R4_1u", 11.25, r4, 1, 1, 0, "?", "/", "tl");
  add("R4_2.75u", 12.25, r4, 2.75, 1, 1, "Shift", undefined, "c");
  add("R4_1u", navX + 1, r4, 1, 1, 1, "↑", undefined, "c");
  add("R4_1u", numX, r4, 1, 1, 0, "1", "End", "tl");
  add("R4_1u", numX + 1, r4, 1, 1, 0, "2", "↓", "tl");
  add("R4_1u", numX + 2, r4, 1, 1, 0, "3", "PgDn", "tl");
  add("R4-R4_1u", numX + 3, r4, 1, 2, 1, "Enter", undefined, "c");

  // Row 5: Bottom row (R4 + Convex 6.25u)
  const r5 = 5.25;
  add("R4_1.25u", 0, r5, 1.25, 1, 1, "Ctrl", undefined, "c");
  add("R4_1.25u", 1.25, r5, 1.25, 1, 1, "Win", undefined, "c");
  add("R4_1.25u", 2.5, r5, 1.25, 1, 1, "Alt", undefined, "c");
  add("Convex_6.25u", 3.75, r5, 6.25, 1, 0, "", undefined, "c");
  add("R4_1.25u", 10.0, r5, 1.25, 1, 1, "Alt", undefined, "c");
  add("R4_1.25u", 11.25, r5, 1.25, 1, 1, "Win", undefined, "c");
  add("R4_1.25u", 12.5, r5, 1.25, 1, 1, "Menu", undefined, "c");
  add("R4_1.25u", 13.75, r5, 1.25, 1, 1, "Ctrl", undefined, "c");
  add("R4_1u", navX, r5, 1, 1, 1, "←", undefined, "c");
  add("R4_1u", navX + 1, r5, 1, 1, 1, "↓", undefined, "c");
  add("R4_1u", navX + 2, r5, 1, 1, 1, "→", undefined, "c");
  add("R4_2u", numX, r5, 2, 1, 0, "0", "Ins", "tl");
  add("R4_1u", numX + 2, r5, 1, 1, 0, ".", "Del", "tl");

  const pad = 0.3 * PITCH;
  const tileW = 23.3 * PITCH;
  const tileH = 6.85 * PITCH;
  return { keys, tileW, tileH, pad };
}
