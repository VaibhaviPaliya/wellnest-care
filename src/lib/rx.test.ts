import { describe, expect, it } from "vitest";
import { matchMedicine, parseRxReply, rxPrompt, type Medicine } from "./rx";

const list: Medicine[] = [
  { id: "m1", name: "Metformin", dose: "500 mg · 30 tabs", price: 45 },
  { id: "m2", name: "Amlodipine", dose: "5 mg · 30 tabs", price: 60 },
  { id: "m5", name: "Aspirin (low dose)", dose: "75 mg · 30 tabs", price: 25 },
  { id: "m7", name: "Vitamin D3", dose: "60,000 IU · 4 caps", price: 120 },
];

describe("reading a prescription safely", () => {
  it("keeps the model's ids only when they are on our list, and fixes quantities", () => {
    const r = parseRxReply('```json\n{"isPrescription":true,"readable":true,"doctor":"Dr. Rao","date":"02/12/2026","items":[' +
      '{"written":"Tab Glycomet 500mg 1-0-1","medicineId":"m1","qty":2,"instructions":"after food"},' +
      '{"written":"Tab Amlong 5","medicineId":"m2","qty":999},' +
      '{"written":"Tab Pantocid 40","medicineId":"m99","qty":1},' +
      '{"written":"Tab Metformin 500","medicineId":"m1","qty":3}],"warnings":["Strength of Pantocid unclear"]}\n```', list);
    expect(r.doctor).toBe("Dr. Rao");
    expect(r.lines).toHaveLength(3); // the second Metformin line is merged
    expect(r.lines[0]).toMatchObject({ medicineId: "m1", qty: 3, instructions: "after food" });
    expect(r.lines[1]).toMatchObject({ medicineId: "m2", qty: 10 }); // at most 10 packs
    expect(r.lines[2]).toMatchObject({ written: "Tab Pantocid 40", medicineId: null }); // unknown id is not trusted
    expect(r.warnings).toEqual(["Strength of Pantocid unclear"]);
  });
  it("matches by name when the model gives no id, preferring the written strength", () => {
    expect(matchMedicine("T. AMLODIPINE 5MG OD", list)?.id).toBe("m2");
    expect(matchMedicine("Vit D3 60000 IU weekly", list)?.id).toBe("m7");
    expect(matchMedicine("Cap Omeprazole 20", list)).toBeNull();
    const r = parseRxReply('{"items":[{"written":"Tab Aspirin 75 mg HS","medicineId":null,"qty":"1"}]}', list);
    expect(r.lines[0].medicineId).toBe("m5");
  });
  it("rejects replies that aren't JSON and flags non-prescriptions", () => {
    expect(() => parseRxReply("Sorry, I can't help with that.", list)).toThrow(/couldn't be read/);
    expect(parseRxReply('{"isPrescription":false,"items":[]}', list).isPrescription).toBe(false);
    expect(parseRxReply('{"readable":true,"items":[]}', list).readable).toBe(false);
  });
  it("gives the model our list so it can match names", () => {
    const p = rxPrompt(list);
    expect(p).toContain("m1 | Metformin | 500 mg · 30 tabs");
    expect(p).toMatch(/JSON only/);
  });
});
