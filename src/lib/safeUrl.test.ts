import { describe, expect, it } from "vitest";
import { safeFileUrl, safeWebUrl } from "./safeUrl";
describe("safe links", () => {
  it("allows web links and uploaded files only", () => {
    expect(safeWebUrl("https://meet.jit.si/WellNest-1")).toBe("https://meet.jit.si/WellNest-1");
    expect(safeWebUrl("javascript:alert(1)")).toBeUndefined();
    expect(safeWebUrl(" JAVASCRIPT:alert(1)")).toBeUndefined();
    expect(safeFileUrl("data:application/pdf;base64,JVBER")).toBe("data:application/pdf;base64,JVBER");
    expect(safeFileUrl("data:text/html;base64,PHNjcmlwdD4=")).toBeUndefined();
    expect(safeFileUrl("javascript:alert(1)")).toBeUndefined();
    expect(safeFileUrl("data:application/pdf;base64,JVBER", false)).toBeUndefined();
  });
});
