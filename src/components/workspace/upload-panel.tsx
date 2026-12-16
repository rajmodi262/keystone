"use client";

import { useRef, useState } from "react";
import { extractPdfText } from "@/lib/pdf-ocr";
import { takeoffFromIfc, takeoffToText, type Takeoff } from "@/lib/ifc";
import { TakeoffTable } from "./takeoff-table";

const MAX_IFC_BYTES = 100 * 1024 * 1024; // parsed in browser memory
const isIfc = (f: File) => /\.ifc$/i.test(f.name);

const DISCIPLINES = ["SPEC", "STRUCT", "ARCH", "MECH", "ELEC", "CIVIL", "RFI", "OTHER"];

export function UploadPanel({
  projectId,
  onUploaded,
}: {
  projectId: string;
  onUploaded: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [form, setForm] = useState({
    code: "",
    title: "",
    discipline: "SPEC",
    revision: "A",
  });
  const [takeoff, setTakeoff] = useState<Takeoff | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Show a model's quantities as soon as it is chosen, before anything is saved.
  const onFile = async (file: File | undefined) => {
    setTakeoff(null);
    setError(null);
    setOk(null);
    if (!file || !isIfc(file)) return;
    if (file.size > MAX_IFC_BYTES) {
      setError("This model is over the 100 MB limit.");
      return;
    }
    setBusy(true);
    setMsg("Reading model…");
    try {
      const wasm = new URL("web-ifc/web-ifc.wasm", import.meta.url).href;
      const result = await takeoffFromIfc(new Uint8Array(await file.arrayBuffer()), wasm);
      if (result.elements === 0) {
        setError("No building elements found in this IFC file.");
        return;
      }
      setTakeoff(result);
      setForm((f) => ({
        ...f,
        code: f.code || "MODEL",
        title: f.title || file.name.replace(/\.ifc$/i, ""),
      }));
    } catch {
      setError("This does not look like a valid IFC file.");
    } finally {
      setBusy(false);
      setMsg(null);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setOk(null);
    const file = fileRef.current?.files?.[0];
    if (!file) {
      setError("Choose a PDF or IFC file first.");
      return;
    }
    setBusy(true);
    try {
      let text: string;
      let usedOcr = false;
      let discipline = form.discipline;
      if (isIfc(file)) {
        if (!takeoff) {
          setError("This model could not be read.");
          return;
        }
        text = takeoffToText(takeoff, file.name);
        // A model is evidence, not a contract document, so it is never a
        // party to a conflict.
        discipline = "OTHER";
      } else {
        setMsg("Reading PDF…");
        ({ text, usedOcr } = await extractPdfText(file, setMsg));
        if (text.trim().length < 10) {
          setError("No readable text found in this PDF.");
          return;
        }
      }
      setMsg(usedOcr ? "OCR complete — ingesting…" : "Ingesting…");

      const fd = new FormData();
      fd.set("projectId", projectId);
      fd.set("code", form.code);
      fd.set("title", form.title);
      fd.set("discipline", discipline);
      fd.set("revision", form.revision);
      fd.set("rawText", text);
      fd.set("fileName", file.name);

      const res = await fetch("/api/upload", { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Upload failed");
        return;
      }
      setOk(
        `Ingested ${form.code}${usedOcr ? " (via OCR)" : ""} — ${data.chunks} chunks, ${data.refs} references.`,
      );
      setForm({ code: "", title: "", discipline: "SPEC", revision: "A" });
      if (fileRef.current) fileRef.current.value = "";
      setTakeoff(null);
      onUploaded();
    } catch {
      setError("Could not process this file.");
    } finally {
      setBusy(false);
      setMsg(null);
    }
  };

  const field =
    "mono w-full rounded border border-line bg-ink/60 px-3 py-2 text-[12px] text-chalk outline-none placeholder:text-muted-2 focus:border-blueprint";

  return (
    <div className="rounded border border-line bg-graphite/60 p-5">
      <button
        onClick={() => setOpen((o) => !o)}
        className="mono flex w-full items-center justify-between text-[10px] tracking-[0.24em] text-muted-2"
      >
        <span>ADD DOCUMENT (PDF) OR MODEL (IFC)</span>
        <span className="text-blueprint">{open ? "−" : "+"}</span>
      </button>

      {open && (
        <form onSubmit={submit} className="mt-4 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <input
              className={field}
              placeholder="Code · e.g. S-203"
              value={form.code}
              onChange={(e) => setForm({ ...form, code: e.target.value })}
              required
            />
            <input
              className={field}
              placeholder="Revision · A"
              value={form.revision}
              onChange={(e) => setForm({ ...form, revision: e.target.value })}
            />
          </div>
          <input
            className={field}
            placeholder="Title · e.g. Roof Framing Plan"
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
            required
          />
          <select
            className={field}
            aria-label="Discipline"
            disabled={!!takeoff}
            value={takeoff ? "OTHER" : form.discipline}
            onChange={(e) => setForm({ ...form, discipline: e.target.value })}
          >
            {DISCIPLINES.map((d) => (
              <option key={d} value={d} className="bg-graphite">
                {d}
              </option>
            ))}
          </select>
          <input
            ref={fileRef}
            type="file"
            aria-label="PDF or IFC file"
            accept="application/pdf,.ifc"
            onChange={(e) => onFile(e.target.files?.[0])}
            className="mono w-full text-[11px] text-muted file:mr-3 file:rounded file:border file:border-line file:bg-blueprint/10 file:px-3 file:py-1.5 file:text-[10px] file:tracking-[0.1em] file:text-blueprint"
          />

          <p className="mono text-[10px] text-muted-2">
            Text PDFs parse instantly; scanned/image PDFs are OCR&apos;d in your
            browser. IFC models are measured in your browser too.{" "}
            <a
              href="/sample-model.ifc"
              download
              className="text-blueprint underline underline-offset-2"
            >
              Get a sample model
            </a>
          </p>

          {takeoff && <TakeoffTable takeoff={takeoff} />}

          {msg && <p className="mono text-[11px] text-blueprint">{msg}</p>}
          {error && <p className="mono text-[11px] text-danger">{error}</p>}
          {ok && <p className="mono text-[11px] text-blueprint">{ok}</p>}

          <button
            type="submit"
            disabled={busy}
            className="mono w-full rounded bg-blueprint py-2.5 text-[11px] font-semibold tracking-[0.12em] text-[#06212e] transition-colors hover:bg-[#5ccfff] disabled:opacity-50"
          >
            {busy ? msg ?? "WORKING…" : "UPLOAD & INGEST"}
          </button>
        </form>
      )}
    </div>
  );
}
