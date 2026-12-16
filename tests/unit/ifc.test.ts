import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { takeoffFromIfc, takeoffToText } from "@/lib/ifc";

const sample = readFileSync("public/sample-model.ifc", "utf8");
const parse = (ifc: string) => takeoffFromIfc(new TextEncoder().encode(ifc));
const row = (t: Awaited<ReturnType<typeof parse>>, type: string) =>
  t.rows.find((r) => r.type === type)!;

describe("IFC take-off", () => {
  it("counts elements and groups them by type", async () => {
    const t = await parse(sample);
    expect(t.schema).toBe("IFC4");
    expect(t.elements).toBe(5);
    expect(t.rows.map((r) => [r.type, r.name, r.count])).toEqual([
      ["Column", "Column 300 x 300", 1],
      ["Door", "Single Door 900 x 2100", 1],
      ["Slab", "Ground Slab 200", 1],
      ["Wall", "Exterior Wall 200", 2],
    ]);
  });

  it("uses exported quantities and measures missing volumes", async () => {
    const t = await parse(sample);
    // Wall 1 states 2.4 m3; wall 2 has none, so its 4 x 0.2 x 3 m box is measured.
    expect(row(t, "Wall").volume.total).toBeCloseTo(4.8, 3);
    expect(row(t, "Wall").measured).toBe(1);
    expect(row(t, "Wall").area.total).toBeCloseTo(12, 3); // side area, not footprint
    expect(row(t, "Wall").length.total).toBeCloseTo(4, 3); // 4000 mm
    expect(row(t, "Slab").volume.total).toBeCloseTo(5, 3);
    expect(row(t, "Column").volume.total).toBeCloseTo(0.27, 3);
    expect(row(t, "Door")).toMatchObject({
      measured: 0,
      area: { total: 1.89, known: 1 },
      volume: { total: 0, known: 0 },
    });
  });

  it("converts cubic feet to cubic metres", async () => {
    const feet = sample.replace(
      "IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);",
      `IFCCONVERSIONBASEDUNIT(#901,.VOLUMEUNIT.,'CUBIC FOOT',#902);
#901=IFCDIMENSIONALEXPONENTS(3,0,0,0,0,0,0);
#902=IFCMEASUREWITHUNIT(IFCVOLUMEMEASURE(0.028316846592),#903);
#903=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);`,
    );
    expect(feet).not.toBe(sample);
    const t = await parse(feet);
    // Wall 1 now states 2.4 ft3; wall 2 is still measured at 2.4 m3.
    expect(row(t, "Wall").volume.total).toBeCloseTo(2.4 * 0.028316846592 + 2.4, 3);
  });

  it("reads IFC2X3 walls and merges Revit ids", async () => {
    let id = 314159;
    const t = await parse(
      sample
        .replace("FILE_SCHEMA(('IFC4'))", "FILE_SCHEMA(('IFC2X3'))")
        .replace(/IFCWALL\((.*?),'Exterior Wall 200',(.*?),\.STANDARD\.\)/g, (_, a, b) =>
          `IFCWALLSTANDARDCASE(${a},'Basic Wall:Generic 200:${id++}',${b})`),
    );
    expect(row(t, "Wall")).toMatchObject({ name: "Basic Wall:Generic 200", count: 2 });
  });

  it("writes a readable summary", async () => {
    const text = takeoffToText(await parse(sample), "sample-model.ifc");
    expect(text).toContain(
      "Exterior Wall 200: count 2, length 4 m (1 of 2), area 12 m2 (1 of 2), volume 4.8 m3 (measured)",
    );
  });

  it("finds nothing in a file that is not IFC", async () => {
    const t = await parse("this is not a model").catch(() => null);
    expect(t?.elements ?? 0).toBe(0);
  });
});
