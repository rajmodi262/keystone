import { describe, type Takeoff } from "@/lib/ifc";

export function TakeoffTable({ takeoff }: { takeoff: Takeoff }) {
  return (
    <div className="max-h-80 overflow-auto rounded border border-line">
      <table className="mono w-full text-left text-[11px]">
        <caption className="border-b border-line px-3 py-2 text-left text-[10px] tracking-[0.14em] text-muted-2">
          QUANTITIES · {takeoff.elements} ELEMENTS · {takeoff.schema}
        </caption>
        <thead className="text-muted-2">
          <tr className="border-b border-line">
            {["Type", "Name", "Count", "Length", "Area", "Volume"].map((h) => (
              <th key={h} scope="col" className="px-3 py-2 font-normal">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {takeoff.rows.map((r) => (
            <tr key={`${r.type}|${r.name}`} className="border-b border-line last:border-0">
              <td className="px-3 py-2 text-blueprint">{r.type}</td>
              <td className="px-3 py-2 text-chalk">{r.name}</td>
              <td className="px-3 py-2 text-muted">{r.count}</td>
              <td className="px-3 py-2 text-muted">{describe(r.length, "m", r.count)}</td>
              <td className="px-3 py-2 text-muted">{describe(r.area, "m²", r.count)}</td>
              <td className="px-3 py-2 text-muted">
                {describe(r.volume, "m³", r.count)}
                {r.measured > 0 && " *"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mono px-3 py-2 text-[10px] text-muted-2">
        * Includes volume measured from the 3D shape, because the model did not state it.
      </p>
    </div>
  );
}
