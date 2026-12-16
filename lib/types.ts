// ─── FATTURE ────────────────────────────────────────────────────────────────
export type FatturaStatus =
  | "Da inviare"
  | "Inviata"
  | "Pagata"
  | "In ritardo";

export type TrimestreIVA =
  | "Q1 2024" | "Q2 2024" | "Q3 2024" | "Q4 2024"
  | "Q1 2025" | "Q2 2025" | "Q3 2025" | "Q4 2025"
  | "Q1 2026" | "Q2 2026" | "Q3 2026" | "Q4 2026"
  | "Q1 2027" | "Q2 2027" | "Q3 2027" | "Q4 2027"
  | "Q1 2028" | "Q2 2028" | "Q3 2028" | "Q4 2028";

export interface Fattura {
  id: string;
  nome: string;
  importo: number;           // imponibile (compenso senza rivalsa INPS)
  incassoNetto: number;      // importo × 1.04 × (1 + 0.22 − 0.20) = importo × 1.0608 (lordo IVA, netto ritenuta)
  iva22: number;             // importo × 1.04 × 0.22 (IVA su base imponibile + INPS rivalsa 4%)
  ritenuta: number;          // importo × 1.04 × 0.20 (su compenso + rivalsa INPS, DPR 600/73 art. 25)
  status: FatturaStatus;
  trimestreIVA: TrimestreIVA | null;
  dataInvio: string | null;
  dataIncasso: string | null;
  dataIncassoAtteso: string | null; // campo opzionale Notion "Data incasso atteso" — sovrascrive regola +30gg
  fileFattura: string | null;
  cliente: string | null;
  progetto: string | null;
  /** Fatturata da un socio con la sua partita IVA: conta nel progetto, non nello Studio. */
  fuoriStudio: boolean;
  /** Fattura senza rivalsa INPS 4%: l'imponibile IVA coincide con l'importo. */
  senzaRivalsa: boolean;
  createdAt: string;
}

// ─── FATTURE RICEVUTE ────────────────────────────────────────────────────────
export interface FatturaRicevuta {
  id: string;
  nome: string;
  fornitore: string | null;
  dataFattura: string | null;
  scadenza: string | null;
  dataPagamento: string | null;
  importo: number;          // netto da pagare al fornitore (bonifico)
  importoIVA: number;       // IVA in acquisto detraibile (credito IVA vs Erario)
  importoRitenuta: number;  // ritenuta d'acconto da versare all'Erario (0 se non applicabile)
  reverseCharge: boolean;   // true = inversione contabile (B2B), IVA non pagata al fornitore
  status: string | null;
  progetto: string | null;
  fileFattura: string | null;
}

// ─── ANTICIPI SOCI ───────────────────────────────────────────────────────────
export type AnticipoStato = "Pianificato" | "Pagato";
/** Compenso = anticipo sul compenso del socio. Rimborsi e restituzioni sono
 *  uscite verso il socio che non contano nei suoi compensi. */
export type AnticipoTipo = "Compenso" | "Rimborso spese" | "Restituzione versamento";
export type Socio = "Rosario" | "Massimo";

export interface AnticipoSocio {
  id: string;
  socio: Socio;
  data: string;      // pianificata, oppure data effettiva del bonifico se Pagato
  importo: number;
  stato: AnticipoStato;
  tipo: AnticipoTipo;
}

// ─── SCADENZE IVA (calcolate dalle fatture) ──────────────────────────────────
export interface ScadenzaCalcolata {
  trimestre: TrimestreIVA;
  periodo: string;
  scadenzaStr: string;
  scadenzaIso: string;
  totaleIVA: number;
  versata: boolean;
  urgent: boolean;
}

// ─── CLIENTI ─────────────────────────────────────────────────────────────────
export interface Cliente {
  id: string;
  nome: string;
  status: string | null;
  potenziale2026: string | null;
  prossimoContatto: string | null;
  ultimoContatto: string | null;
  noteNurturing: string | null;
}

// ─── FORNITORI ───────────────────────────────────────────────────────────────
export type FornitoreCategoria = "Freelance" | "Agenzia";
export type FornitoreStatus = "Attivo" | "Inattivo";

export interface Fornitore {
  id: string;
  nome: string;
  categoria: FornitoreCategoria;
  pIVA: string | null;
  conIVA: boolean;
  ritenuta: boolean;
  percentualeRitenuta: number | null;
  contatto: string | null;
  email: string | null;
  status: FornitoreStatus;
  note: string | null;
}

// ─── NOTE SPESE ──────────────────────────────────────────────────────────────
export type NotaSpeseOwner = "Rosario" | "Massimo" | "Arianna";
export type NotaSpeseCategoria =
  | "Software"
  | "Abbonamento"
  | "Pasto-Catering"
  | "Trasporto"
  | "Cancelleria"
  | "Altro";
export type NotaSpeseStatus = "Da rimborsare" | "Rimborsato";

export interface NotaSpese {
  id: string;
  descrizione: string;
  owner: NotaSpeseOwner;
  data: string | null;
  importo: number;
  categoria: NotaSpeseCategoria;
  progetto: string | null;
  statusRimborso: NotaSpeseStatus;
  file: string | null;
  protocolloLunedi: boolean;
}

// ─── PIPELINE SALES ──────────────────────────────────────────────────────────
export type DealStatus = "Open" | "Won" | "Lost" | "Freeze";
export type DealProbabilita = "Alta 75-100%" | "Media 40-74%" | "Bassa 0-39%" | null;
export type DealStadio = "Discovery" | "Proposta inviata" | "Negoziazione" | "Chiusura" | null;
export type DealFonte = "Passaparola" | "Evento" | "Partner" | "Inbound" | "Altro" | "Cliente" | "Amici" | null;

export interface Deal {
  id: string;
  opportunita: string;
  status: DealStatus;
  valore: number;
  probabilita: DealProbabilita;
  fonte: DealFonte;
  dataChiusura: string | null;
  stadio: DealStadio;
  contattoId: string | null;
  clienteId: string | null;
  progettoId: string | null;
}

// ─── MONDAY PROTOCOL ─────────────────────────────────────────────────────────
export interface MondayAlert {
  tipo: "fattura_da_inviare" | "fattura_ritardo" | "spesa_da_pagare" | "rimborso_da_liquidare" | "scadenza_iva" | "anticipo_scoperto";
  count: number;
  urgente: boolean;
  label: string;
  href: string;
}
