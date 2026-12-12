import { useEffect, useState } from "react";
import { registerGuardHost } from "../store/clientGuard";
import type { AskRequest, Answer, Candidate } from "../store/clientGuard";

const CAMPOS: [keyof Candidate, string][] = [["sot", "SOT"], ["nombre", "Cliente"], ["cid", "CID"], ["proy", "Proyecto"]];

/** Ventana «¿Es el mismo cliente?»: se monta una vez en la aplicación. */
export default function ClientGuardHost() {
  const [req, setReq] = useState<(AskRequest & { done: (a: Answer) => void }) | null>(null);
  useEffect(() => {
    registerGuardHost((r) => new Promise<Answer>((done) => setReq({ ...r, done })));
    return () => registerGuardHost(null);
  }, []);
  if (!req) return null;
  const close = (a: Answer) => { req.done(a); setReq(null); };
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-3" role="dialog" aria-modal="true">
      <div className="pop-solid max-h-[90vh] w-full max-w-lg space-y-3 overflow-y-auto rounded-xl border p-4 shadow-xl">
        <h3 className="text-base font-semibold">¿Es el mismo cliente?</h3>
        <p className="text-sm text-slate-600">Lo que escribiste se parece a un cliente que ya tienes guardado. Así evitas que se cree doble.</p>
        {req.candidates.map((c) => (
          <div key={c.id} className="rounded-lg border border-slate-200 p-3">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-slate-400"><th></th><th>Lo que escribiste</th><th>Ya guardado</th></tr></thead>
              <tbody>
                {CAMPOS.map(([k, label]) => {
                  const hit = c.coinciden.includes(k);
                  return (
                    <tr key={k} className={hit ? "font-semibold text-emerald-700" : "text-slate-600"}>
                      <td className="pr-2 text-xs">{label}{hit ? " ✓" : ""}</td>
                      <td className="pr-2 break-words">{req.mine[k as keyof typeof req.mine] || "—"}</td>
                      <td className="break-words">{String(c[k] || "—")}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <button className="btn-primary mt-2 w-full" onClick={() => close({ same: c })}>Sí, es el mismo: usar SOT {c.sot}</button>
          </div>
        ))}
        <button className="btn-secondary w-full" onClick={() => close({ other: true })}>No, es otro cliente</button>
        <button className="w-full text-xs text-slate-500 underline" onClick={() => close(null)}>Decidir después</button>
      </div>
    </div>
  );
}
