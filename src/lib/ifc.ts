// Quantity take-off from an IFC building model: what is in it, how many, and
// how much. Runs in the browser (like PDF extraction) because models are often
// far larger than the serverless upload limit; only the result is uploaded.
//
// Quantities come from the model's own base quantities (Qto_*) when the author
// exported them. A missing volume is measured from the element's 3D shape.
import type { IfcAPI } from "web-ifc";

// `known` is how many elements had a value, so a partial total is never shown
// as if it covered the whole group.
export interface Quantity {
  total: number;
  known: number;
}

export interface TakeoffRow {
  type: string; // "Wall"
  name: string; // "Exterior Wall 200"
  count: number;
  length: Quantity; // m
  area: Quantity; // m2
  volume: Quantity; // m3
  measured: number; // how many elements had their volume measured from geometry
}

export interface Takeoff {
  schema: string;
  elements: number;
  rows: TakeoffRow[];
}

// Preferred first. Footprint, cross-section and outer surface areas are left out
// on purpose: adding those to side areas would give a meaningless total.
const AREA = ["NetSideArea", "GrossSideArea", "NetArea", "GrossArea", "Area"];
const VOLUME = ["NetVolume", "GrossVolume", "Volume"];
const LENGTH = ["Length"];

// Their solid volume says nothing about cost or material, so never measure it.
const COUNT_ONLY = new Set(["Door", "Window", "Railing", "Opening"]);

const SI_PREFIX: Record<string, number> = {
  KILO: 1e3,
  DECI: 1e-1,
  CENTI: 1e-2,
  MILLI: 1e-3,
};

type Ref = { value: number } | null | undefined;

export async function takeoffFromIfc(
  bytes: Uint8Array,
  wasmUrl?: string, // browser only; Node finds the file itself
): Promise<Takeoff> {
  // Several MB, so load it only when someone opens a model.
  const WebIFC = await import("web-ifc");
  const api = new WebIFC.IfcAPI();
  await api.Init(wasmUrl ? () => wasmUrl : undefined, true);
  api.SetLogLevel(WebIFC.LogLevel.LOG_LEVEL_OFF);

  const model = api.OpenModel(bytes, { COORDINATE_TO_ORIGIN: true });
  if (model < 0) throw new Error("Not a readable IFC file");
  try {
    const ids = (type: number) => {
      const v = api.GetLineIDsWithType(model, type, true);
      return Array.from({ length: v.size() }, (_, i) => v.get(i));
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const line = (ref: Ref): any => (ref ? api.GetLine(model, ref.value) : null);

    // IFC2X3 / IFC4 say "building element", IFC4X3 says "built element".
    const elementIds = Array.from(
      new Set([...ids(WebIFC.IFCBUILDINGELEMENT), ...ids(WebIFC.IFCBUILTELEMENT)]),
    );
    const scale = readUnits(ids(WebIFC.IFCUNITASSIGNMENT)[0], line);

    // element id -> { NetVolume: 2.4, ... }, already in metres
    const quantities = new Map<number, Record<string, number>>();
    for (const id of ids(WebIFC.IFCRELDEFINESBYPROPERTIES)) {
      const rel = line({ value: id });
      const set = line(rel.RelatingPropertyDefinition);
      if (!set?.Quantities) continue;
      const found: Record<string, number> = {};
      for (const ref of set.Quantities) {
        const q = line(ref);
        const name = q?.Name?.value;
        if (q?.LengthValue) found[name] = q.LengthValue.value * scale.length;
        if (q?.AreaValue) found[name] = q.AreaValue.value * scale.area;
        if (q?.VolumeValue) found[name] = q.VolumeValue.value * scale.volume;
      }
      for (const el of rel.RelatedObjects) {
        quantities.set(el.value, { ...quantities.get(el.value), ...found });
      }
    }

    const elements = elementIds.map((id) => {
      const el = line({ value: id });
      const type = typeName(api.GetNameFromTypeCode(api.GetLineType(model, id)));
      const q = quantities.get(id) ?? {};
      const pick = (names: string[]) => names.map((n) => q[n]).find((v) => v > 0);
      return {
        id,
        type,
        name: groupName(el.ObjectType?.value || el.Name?.value || "Unnamed"),
        length: pick(LENGTH),
        area: pick(AREA),
        volume: pick(VOLUME),
      };
    });

    const toMeasure = elements
      .filter((e) => e.volume === undefined && !COUNT_ONLY.has(e.type))
      .map((e) => e.id);
    const measured = measureVolumes(api, model, toMeasure);

    const rows = new Map<string, TakeoffRow>();
    for (const e of elements) {
      const key = `${e.type}|${e.name}`;
      const row = rows.get(key) ?? {
        type: e.type,
        name: e.name,
        count: 0,
        length: { total: 0, known: 0 },
        area: { total: 0, known: 0 },
        volume: { total: 0, known: 0 },
        measured: 0,
      };
      row.count += 1;
      add(row.length, e.length);
      add(row.area, e.area);
      add(row.volume, e.volume ?? measured.get(e.id));
      if (measured.has(e.id)) row.measured += 1;
      rows.set(key, row);
    }

    return {
      schema: api.GetModelSchema(model),
      elements: elements.length,
      rows: Array.from(rows.values()).sort(
        (a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name),
      ),
    };
  } finally {
    api.CloseModel(model);
  }
}

// Plain text, so a model goes through the same pipeline as a spec or drawing
// (references, search, questions).
export function takeoffToText(t: Takeoff, fileName: string): string {
  const header = [
    `IFC MODEL ${fileName}`,
    `Schema ${t.schema}. ${t.elements} building elements.`,
    "Quantities are the model's own where present; volumes marked (measured) come from the 3D shape.",
  ].join("\n");

  const types = Array.from(new Set(t.rows.map((r) => r.type)));
  const sections = types.map((type) => {
    const lines = t.rows.filter((r) => r.type === type).map(describeRow);
    return [type.toUpperCase(), ...lines].join("\n");
  });
  return [header, ...sections].join("\n\n");
}

function describeRow(r: TakeoffRow): string {
  const parts = [`count ${r.count}`];
  if (r.length.known) parts.push(`length ${describe(r.length, "m", r.count)}`);
  if (r.area.known) parts.push(`area ${describe(r.area, "m2", r.count)}`);
  if (r.volume.known)
    parts.push(
      `volume ${describe(r.volume, "m3", r.count)}${r.measured ? " (measured)" : ""}`,
    );
  return `${r.name}: ${parts.join(", ")}`;
}

// "12 m2", or "12 m2 (1 of 2)" when some elements have no value.
export function describe(q: Quantity, unit: string, count: number): string {
  if (!q.known) return "-";
  const partial = q.known < count ? ` (${q.known} of ${count})` : "";
  // Two decimals, but never round a small real quantity down to zero.
  const shown = Number(q.total.toFixed(2)) || Number(q.total.toPrecision(2));
  return `${shown} ${unit}${partial}`;
}

function add(q: Quantity, value: number | undefined) {
  if (value === undefined) return;
  q.total += value;
  q.known += 1;
}

// "IFCWALLSTANDARDCASE" / "IfcWallStandardCase" -> "Wall"
// A proxy is IFC's placeholder for "the author gave no real type".
function typeName(raw: string): string {
  const name = raw.replace(/^ifc/i, "").replace(/(StandardCase|ElementedCase)$/i, "");
  return /^BuildingElementProxy$/i.test(name) ? "Unclassified" : name;
}

// Revit writes "Basic Wall:Generic 200:314159"; the trailing id would put every
// element in a group of its own.
function groupName(name: string): string {
  return name.replace(/:\d+$/, "").trim();
}

// Factors that turn the file's declared units into metres, m2 and m3.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function readUnits(assignmentId: number | undefined, line: (r: Ref) => any) {
  const scale = { length: 1, area: 1, volume: 1 };
  const units = assignmentId ? line({ value: assignmentId }).Units : [];
  for (const ref of units) {
    const unit = line(ref);
    const kind = unit?.UnitType?.value;
    const key =
      kind === "LENGTHUNIT" ? "length"
      : kind === "AREAUNIT" ? "area"
      : kind === "VOLUMEUNIT" ? "volume"
      : null;
    if (key) scale[key] = unitFactor(unit, key, line);
  }
  return scale;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function unitFactor(unit: any, key: string, line: (r: Ref) => any): number {
  // Feet, inches and so on: a factor times another unit.
  if (unit.ConversionFactor) {
    const measure = line(unit.ConversionFactor);
    return measure.ValueComponent.value * unitFactor(line(measure.UnitComponent), key, line);
  }
  // A prefix applies before the power: 1 mm2 is (0.001 m)^2.
  const power = { length: 1, area: 2, volume: 3 }[key] ?? 1;
  return (SI_PREFIX[unit.Prefix?.value] ?? 1) ** power;
}

// Volume of a closed mesh: the signed volumes of the tetrahedra that join each
// triangle to the origin add up to the enclosed volume.
// shortcut: assumes closed, non-overlapping solids; check it before trusting open shells.
function measureVolumes(api: IfcAPI, model: number, ids: number[]) {
  const volumes = new Map<number, number>();
  if (!ids.length) return volumes;

  api.StreamMeshes(model, ids, (mesh) => {
    let total = 0;
    for (let g = 0; g < mesh.geometries.size(); g++) {
      const placed = mesh.geometries.get(g);
      const geometry = api.GetGeometry(model, placed.geometryExpressID);
      // Each vertex is x, y, z followed by its normal.
      const v = api.GetVertexArray(geometry.GetVertexData(), geometry.GetVertexDataSize());
      const idx = api.GetIndexArray(geometry.GetIndexData(), geometry.GetIndexDataSize());
      let solid = 0;
      for (let i = 0; i < idx.length; i += 3) {
        const [a, b, c] = [idx[i] * 6, idx[i + 1] * 6, idx[i + 2] * 6];
        solid +=
          v[a] * (v[b + 1] * v[c + 2] - v[b + 2] * v[c + 1]) +
          v[a + 1] * (v[b + 2] * v[c] - v[b] * v[c + 2]) +
          v[a + 2] * (v[b] * v[c + 1] - v[b + 1] * v[c]);
      }
      total += (Math.abs(solid) / 6) * Math.abs(determinant(placed.flatTransformation));
      geometry.delete();
    }
    if (total > 0) volumes.set(mesh.expressID, total);
  });
  return volumes;
}

// How much a placement scales volume (the 3x3 part of a 4x4 matrix).
function determinant(m: number[]): number {
  return (
    m[0] * (m[5] * m[10] - m[6] * m[9]) -
    m[4] * (m[1] * m[10] - m[2] * m[9]) +
    m[8] * (m[1] * m[6] - m[2] * m[5])
  );
}
