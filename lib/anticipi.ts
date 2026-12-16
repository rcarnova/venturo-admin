import { DB, queryAll, mapAnticipo } from "./notion";
import type { AnticipoSocio } from "./types";

// Fonte unica: db Notion "Anticipo Soci". Una riga per socio e per bonifico.
// Se il db non e' configurato l'errore deve vedersi: un piano vuoto farebbe
// sembrare la cassa piu' libera di quanto sia.
export async function getAnticipiSoci(): Promise<AnticipoSocio[]> {
  if (!DB.ANTICIPI) throw new Error("NOTION_DB_ANTICIPI non configurato");
  const pagine = await queryAll(DB.ANTICIPI);
  const righe = pagine.map(mapAnticipo);
  const invalida = righe.find((a) => !a.data || !a.socio || !(a.importo > 0));
  if (invalida) throw new Error(`Anticipo Soci: riga incompleta (${invalida.id})`);
  return righe.sort((a, b) => a.data.localeCompare(b.data));
}

/** Totali per socio: compensi pagati e ancora da pagare. Rimborsi spese e
 *  restituzioni di versamenti stanno a parte (altroDaPagare): sono soldi dovuti
 *  al socio, non compenso. */
export function riepilogoSoci(anticipi: AnticipoSocio[]) {
  const soci = Array.from(new Set(anticipi.map((a) => a.socio)));
  return soci.map((socio) => {
    const righe = anticipi.filter((a) => a.socio === socio);
    const compensi = righe.filter((a) => a.tipo === "Compenso");
    const somma = (lista: AnticipoSocio[], stato: AnticipoSocio["stato"]) => lista.filter((a) => a.stato === stato).reduce((s, a) => s + a.importo, 0);
    const altro = righe.filter((a) => a.tipo !== "Compenso");
    return { socio, pagato: somma(compensi, "Pagato"), pianificato: somma(compensi, "Pianificato"), altroDaPagare: somma(altro, "Pianificato") };
  });
}
