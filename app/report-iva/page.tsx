import { DB, queryAll, mapFattura, mapFatturaRicevuta } from "@/lib/notion";
import { formatEuro, scadenzaVersamentoIVA, periodoTrimestre, calcolaIVACreditoPerTrimestre, calcolaTrimestre, toDateStr } from "@/lib/utils";
import { COSTI_RICORRENTI, IVA_VERSAMENTI, IVA_VERSATE } from "@/lib/config";
import { PageHeader } from "@/components/shared/PageHeader";
import type { TrimestreIVA } from "@/lib/types";

export const revalidate = 0;

const ANNO = new Date().getFullYear();

async function getData() {
  const [fatturePages, ricevutePages] = await Promise.all([
    queryAll(DB.FATTURE),
    queryAll(DB.FATTURE_RICEVUTE),
  ]);
  const fatture = fatturePages.map(mapFattura);
  const ricevute = ricevutePages.map(mapFatturaRicevuta);

  // IVA a debito per trimestre (tutte le annate)
  const debitoPerTrimestre = new Map<string, ReturnType<typeof mapFattura>[]>();
  for (const f of fatture) {
    if (!f.trimestreIVA || f.status === "Da inviare") continue;
    if (!debitoPerTrimestre.has(f.trimestreIVA)) debitoPerTrimestre.set(f.trimestreIVA, []);
    debitoPerTrimestre.get(f.trimestreIVA)!.push(f);
  }

  const today = new Date(); today.setHours(0, 0, 0, 0);

  // Debito stimato dagli incassi previsti. Senza questo un trimestre ancora
  // senza incassi non compare affatto, e il report tace proprio sul periodo che
  // serve pianificare: il Q4 vale piu' di tutti i trimestri chiusi insieme.
  const debitoStimatoPerTrimestre = new Map<string, { nome: string; importo: number; iva22: number; dataAttesa: string }[]>();
  for (const f of fatture) {
    if (f.status !== "Da inviare" || !f.trimestreIVA) continue;
    if (!debitoStimatoPerTrimestre.has(f.trimestreIVA)) debitoStimatoPerTrimestre.set(f.trimestreIVA, []);
    debitoStimatoPerTrimestre.get(f.trimestreIVA)!.push({ nome: f.nome, importo: f.importo, iva22: f.iva22, dataAttesa: f.dataInvio ?? "" });
  }

  // Credito IVA calcolato per ogni anno presente nei dati
  const anniUnici = Array.from(new Set([ANNO, ...Array.from(debitoPerTrimestre.keys()).map(t => Number(t.split(" ")[1])), ...Array.from(debitoStimatoPerTrimestre.keys()).map(t => Number(t.split(" ")[1]))]));
  const creditoTotalePerAnno     = new Map<number, ReturnType<typeof calcolaIVACreditoPerTrimestre>>();
  const creditoFatturePerAnno    = new Map<number, ReturnType<typeof calcolaIVACreditoPerTrimestre>>();
  const creditoRicorrentiPerAnno = new Map<number, ReturnType<typeof calcolaIVACreditoPerTrimestre>>();
  // Escludi "Da ricevere" e reverse charge dall'IVA credito (non ancora ricevute / nessun cash IVA)
  const ricevutePerIVA = ricevute.filter(f => f.status !== "Da ricevere" && !f.reverseCharge);
  for (const anno of anniUnici) {
    creditoTotalePerAnno.set(anno,     calcolaIVACreditoPerTrimestre(ricevutePerIVA, COSTI_RICORRENTI, anno));
    creditoFatturePerAnno.set(anno,    calcolaIVACreditoPerTrimestre(ricevutePerIVA, [], anno));
    creditoRicorrentiPerAnno.set(anno, calcolaIVACreditoPerTrimestre([], COSTI_RICORRENTI, anno));
  }

  const buildTrimestre = (trimestre: string, fatt: ReturnType<typeof mapFattura>[]) => {
    const stimate = debitoStimatoPerTrimestre.get(trimestre) ?? [];
    const ivaDebitoStimato = Math.round(stimate.reduce((s, f) => s + f.iva22, 0) * 100) / 100;
    const annoT = Number(trimestre.split(" ")[1]);
    const ivaCreditoMap         = creditoTotalePerAnno.get(annoT)!;
    const ivaCreditoDaFattureMap     = creditoFatturePerAnno.get(annoT)!;
    const ivaCreditoDaRicorrentiMap  = creditoRicorrentiPerAnno.get(annoT)!;

    const ivaDebito            = Math.round(fatt.reduce((s, f) => s + f.iva22, 0) * 100) / 100;
    const ivaCredito           = Math.round((ivaCreditoMap.get(trimestre) ?? 0) * 100) / 100;
    const ivaCreditoFatture    = Math.round((ivaCreditoDaFattureMap.get(trimestre) ?? 0) * 100) / 100;
    const ivaCreditoRicorrenti = Math.round((ivaCreditoDaRicorrentiMap.get(trimestre) ?? 0) * 100) / 100;
    const ivaNettaCalcolata    = Math.max(0, Math.round((ivaDebito + ivaDebitoStimato - ivaCredito) * 100) / 100);
    const ivaNettaDefinitiva   = IVA_VERSAMENTI[trimestre] ?? ivaNettaCalcolata;
    const hasOverride          = trimestre in IVA_VERSAMENTI;
    const deltaOverride        = hasOverride ? Math.round((ivaNettaDefinitiva - ivaNettaCalcolata) * 100) / 100 : 0;
    const scadenzaStr          = scadenzaVersamentoIVA(trimestre);
    const [d, m, y]            = scadenzaStr.split("/").map(Number);
    const scadenzaDate         = new Date(y, m - 1, d);
    // Versata solo se risulta un pagamento: la scadenza passata non lo prova.
    const dataVersamento       = IVA_VERSATE[trimestre] ?? null;
    const versata              = dataVersamento !== null;
    const scadutaNonConfermata = !versata && scadenzaDate < today;
    const diffDays             = (scadenzaDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24);
    return {
      trimestre: trimestre as TrimestreIVA,
      anno: annoT,
      periodo: periodoTrimestre(trimestre),
      scadenzaStr, scadenzaDate,
      ivaDebito, ivaCredito, ivaCreditoFatture, ivaCreditoRicorrenti,
      ivaNetta: ivaNettaDefinitiva, ivaNettaCalcolata,
      hasOverride, deltaOverride, versata, dataVersamento, scadutaNonConfermata,
      ivaDebitoStimato, stimate,
      urgent: !versata && diffDays <= 15,
      fatture: fatt,
    };
  };

  const tuttiTrimestri = new Set([...Array.from(debitoPerTrimestre.keys()), ...Array.from(debitoStimatoPerTrimestre.keys())]);
  const allTrimestri = Array.from(tuttiTrimestri)
    .map((t) => buildTrimestre(t, debitoPerTrimestre.get(t) ?? []))
    .sort((a, b) => a.scadenzaDate.getTime() - b.scadenzaDate.getTime());

  const trimestri        = allTrimestri.filter(t => t.anno === ANNO);
  const storicoTrimestri = allTrimestri.filter(t => t.anno < ANNO);

  // Totali anno corrente
  const totaleIVAVersata   = trimestri.filter(t => t.versata).reduce((s, t) => s + t.ivaNetta, 0);
  const totaleIVADaVersare = trimestri.filter(t => !t.versata).reduce((s, t) => s + t.ivaNetta, 0);
  const totaleCredito      = trimestri.reduce((s, t) => s + t.ivaCredito, 0);

  // Dettaglio ricevute con IVA detraibile (con fattura SDI) — escludi "Da ricevere" e reverse charge
  const ricevuteConIVA = ricevutePerIVA.filter(f => f.importoIVA > 0);

  // Costi ricorrenti con IVA (senza fattura SDI)
  const costiRicorrentiConIVA = COSTI_RICORRENTI.filter(c => c.aliquotaIVA > 0).map(c => ({
    label: c.label,
    importoNetto: c.importoNetto,
    aliquotaIVA: c.aliquotaIVA,
    ivaPerOccorrenza: Math.round(c.importoNetto * c.aliquotaIVA * 100) / 100,
    frequenzaMesi: c.frequenzaMesi ?? 1,
  }));

  return { trimestri, storicoTrimestri, totaleIVAVersata, totaleIVADaVersare, totaleCredito, ricevuteConIVA, costiRicorrentiConIVA };
}

export default async function ReportIVAPage() {
  const { trimestri, storicoTrimestri, totaleIVAVersata, totaleIVADaVersare, totaleCredito, ricevuteConIVA, costiRicorrentiConIVA } = await getData();

  const totaleStoricoVersato = storicoTrimestri.reduce((s, t) => s + t.ivaNetta, 0);

  return (
    <div>
      <PageHeader
        title="Report IVA"
        subtitle="Liquidazione trimestrale — IVA esigibile alla data fattura, credito acquisti in compensazione"
      />

      {/* Riepilogo anno corrente */}
      <div style={{ fontFamily: "var(--font-mono)", fontSize: "0.65rem", color: "var(--muted)", letterSpacing: "0.08em", textTransform: "uppercase", marginBottom: "0.6rem" }}>
        {ANNO}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: "0.75rem", marginBottom: "2rem" }}>
        <StatCard label="IVA netta versata" value={formatEuro(totaleIVAVersata)} color="#00c864" note={`${ANNO} · versamenti registrati`} />
        <StatCard label="IVA credito acquisti" value={formatEuro(totaleCredito)} color="var(--sage)" note="fatture ricevute + abbonamenti" />
        <StatCard label="IVA netta da versare" value={formatEuro(totaleIVADaVersare)} color={totaleIVADaVersare > 0 ? "var(--accent)" : "var(--muted)"} note="include l'IVA sugli incassi previsti" />
        {storicoTrimestri.length > 0 && (
          <StatCard label="Versato anni prec." value={formatEuro(totaleStoricoVersato)} color="var(--muted)" note={`${storicoTrimestri.length} trim. — dati Notion`} />
        )}
      </div>

      {/* Dettaglio per trimestre — anno corrente */}
      <div style={{ display: "flex", flexDirection: "column", gap: "1rem", marginBottom: "2rem" }}>
        {trimestri.map((t) => (
          <div
            key={t.trimestre}
            style={{
              background: t.urgent ? "rgba(255,60,60,0.02)" : "var(--surface-2)",
              border: `1px solid ${t.urgent ? "rgba(255,60,60,0.3)" : "var(--border)"}`,
              borderRadius: "6px",
              overflow: "hidden",
            }}
          >
            {/* Header trimestre */}
            <div style={{ padding: "0.9rem 1.5rem", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "0.75rem" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "1rem" }}>
                <span style={{ fontFamily: "var(--font-mono)", fontWeight: 600, fontSize: "0.9rem", color: "var(--accent)" }}>
                  {t.trimestre}
                </span>
                <span style={{ fontFamily: "var(--font-mono)", fontSize: "0.7rem", color: "var(--muted)" }}>
                  {t.periodo}
                </span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "1.5rem", flexWrap: "wrap" }}>
                <div style={{ fontFamily: "var(--font-mono)", fontSize: "0.7rem", color: "var(--muted)" }}>
                  Scadenza: <span style={{ color: t.urgent ? "#ff4444" : "var(--text)" }}>{t.scadenzaStr}</span>
                </div>
                <div style={{ fontFamily: "var(--font-mono)", fontSize: "0.7rem", color: "var(--muted)" }}>
                  IVA debito: <span className="num" style={{ color: "var(--accent)" }}>{formatEuro(t.ivaDebito)}</span>
                  {t.ivaDebitoStimato > 0 && (
                    <span style={{ color: "var(--muted-2)" }}> · <span className="num" style={{ color: "#ffb400" }}>~+{formatEuro(t.ivaDebitoStimato)}</span> da incassi previsti</span>
                  )}
                </div>
                {t.ivaCredito > 0 && (
                  <div style={{ fontFamily: "var(--font-mono)", fontSize: "0.7rem", color: "var(--muted)" }}>
                    credito: <span className="num" style={{ color: "var(--sage)" }}>−{formatEuro(t.ivaCredito)}</span>
                  </div>
                )}
                <div style={{ fontFamily: "var(--font-mono)", fontSize: "0.82rem", color: "var(--muted)", display: "flex", alignItems: "center", gap: "0.4rem" }}>
                  {t.hasOverride ? "valore definitivo:" : "da versare:"}
                  <span className="num" style={{ color: t.hasOverride ? "var(--accent)" : t.ivaNetta > 0 ? "var(--text)" : "var(--sage)", fontWeight: 700, fontSize: "0.95rem" }}>
                    {formatEuro(t.ivaNetta)}
                  </span>
                  {t.hasOverride && <span className="badge badge-accent" style={{ fontSize: "0.5rem" }}>confermato</span>}
                </div>
                <span
                  className={`badge ${t.versata ? "badge-success" : t.scadutaNonConfermata || t.urgent ? "badge-error" : "badge-warning"}`}
                  title={t.versata ? `Versata il ${t.dataVersamento}` : t.scadutaNonConfermata ? "Scadenza passata, nessun versamento registrato in IVA_VERSATE" : undefined}
                >
                  {t.versata ? `Versata ${t.dataVersamento?.split("-").reverse().join("/")}` : t.scadutaNonConfermata ? "⚠ Da confermare" : "Da versare"}
                </span>
              </div>
            </div>

            {/* Fatture emesse del trimestre */}
            <div style={{ padding: "0.75rem 1.5rem", borderBottom: t.ivaCredito > 0 ? "1px solid var(--border)" : undefined }}>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr>
                    {["Fattura emessa", "Importo netto", "IVA 22%", "Data incasso"].map((h) => (
                      <th key={h} style={{ fontFamily: "var(--font-mono)", fontSize: "0.6rem", color: "var(--muted-2)", letterSpacing: "0.06em", textTransform: "uppercase", textAlign: "left", paddingBottom: "0.4rem", paddingRight: "1rem" }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {t.fatture.map((f) => (
                    <tr key={f.id} style={{ borderTop: "1px solid var(--border)" }}>
                      <td style={{ padding: "0.4rem 1rem 0.4rem 0", fontSize: "0.82rem", fontWeight: 500 }}>{f.nome}</td>
                      <td style={{ padding: "0.4rem 1rem 0.4rem 0" }}><span className="num">{formatEuro(f.importo)}</span></td>
                      <td style={{ padding: "0.4rem 1rem 0.4rem 0" }}><span className="num" style={{ color: "var(--accent)" }}>{formatEuro(f.iva22)}</span></td>
                      <td style={{ padding: "0.4rem 0" }}><span className="num" style={{ fontSize: "0.72rem", color: "var(--muted)" }}>{f.dataIncasso ? new Date(f.dataIncasso).toLocaleDateString("it-IT") : "—"}</span></td>
                    </tr>
                  ))}
                  {/* Fatture "Da inviare" con data nel trimestre: entrano nell'IVA da versare, quindi vanno elencate */}
                  {t.stimate.map((f) => (
                    <tr key={`stimata-${f.nome}-${f.dataAttesa}`} style={{ borderTop: "1px solid var(--border)" }}>
                      <td style={{ padding: "0.4rem 1rem 0.4rem 0", fontSize: "0.82rem", fontWeight: 500 }}>
                        ⚑ {f.nome} <span style={{ fontFamily: "var(--font-mono)", fontSize: "0.6rem", color: "#ffb400" }}>da emettere</span>
                      </td>
                      <td style={{ padding: "0.4rem 1rem 0.4rem 0" }}><span className="num">{formatEuro(f.importo)}</span></td>
                      <td style={{ padding: "0.4rem 1rem 0.4rem 0" }}><span className="num" style={{ color: "#ffb400" }}>~{formatEuro(f.iva22)}</span></td>
                      <td style={{ padding: "0.4rem 0" }}><span className="num" style={{ fontSize: "0.72rem", color: "var(--muted)" }}>{f.dataAttesa ? `emissione ${new Date(f.dataAttesa).toLocaleDateString("it-IT")}` : "—"}</span></td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={2} style={{ paddingTop: "0.5rem", fontFamily: "var(--font-mono)", fontSize: "0.65rem", color: "var(--muted)" }}>IVA a debito</td>
                    <td colSpan={2} style={{ paddingTop: "0.5rem" }}><span className="num" style={{ color: "var(--accent)", fontWeight: 700, fontSize: "0.9rem" }}>{formatEuro(t.ivaDebito)}</span></td>
                  </tr>
                  {t.ivaDebitoStimato > 0 && (
                    <tr>
                      <td colSpan={2} style={{ paddingTop: "0.25rem", fontFamily: "var(--font-mono)", fontSize: "0.65rem", color: "var(--muted)" }}>
                        IVA a debito — <span style={{ color: "#ffb400" }}>fatture da emettere</span>
                      </td>
                      <td colSpan={2} style={{ paddingTop: "0.25rem" }}><span className="num" style={{ color: "#ffb400", fontWeight: 600 }}>~+{formatEuro(t.ivaDebitoStimato)}</span></td>
                    </tr>
                  )}
                  {t.ivaCreditoFatture > 0 && (
                    <tr>
                      <td colSpan={2} style={{ paddingTop: "0.25rem", fontFamily: "var(--font-mono)", fontSize: "0.65rem", color: "var(--muted)" }}>
                        IVA a credito — <span style={{ color: "var(--sage)" }}>fatture SDI</span>
                      </td>
                      <td colSpan={2} style={{ paddingTop: "0.25rem" }}><span className="num" style={{ color: "var(--sage)", fontWeight: 600 }}>−{formatEuro(t.ivaCreditoFatture)}</span></td>
                    </tr>
                  )}
                  {t.ivaCreditoRicorrenti > 0 && (
                    <tr>
                      <td colSpan={2} style={{ paddingTop: "0.25rem", fontFamily: "var(--font-mono)", fontSize: "0.65rem", color: "var(--muted)" }}>
                        IVA a credito — <span style={{ color: "var(--muted)" }}>abbonamenti (manuale)</span>
                      </td>
                      <td colSpan={2} style={{ paddingTop: "0.25rem" }}><span className="num" style={{ color: "var(--sage)" }}>−{formatEuro(t.ivaCreditoRicorrenti)}</span></td>
                    </tr>
                  )}
                  <tr style={{ borderTop: "1px solid var(--border)" }}>
                    <td colSpan={2} style={{ paddingTop: "0.4rem", fontFamily: "var(--font-mono)", fontSize: "0.65rem", color: "var(--muted)", fontWeight: 700 }}>
                      IVA netta calcolata
                    </td>
                    <td colSpan={2} style={{ paddingTop: "0.4rem" }}>
                      <span className="num" style={{ color: t.hasOverride ? "var(--muted)" : t.ivaNettaCalcolata > 0 ? "var(--text)" : "var(--sage)", fontWeight: t.hasOverride ? 400 : 700, fontSize: t.hasOverride ? "0.82rem" : "1rem", textDecoration: t.hasOverride ? "line-through" : "none" }}>
                        {formatEuro(t.ivaNettaCalcolata)}
                      </span>
                    </td>
                  </tr>
                  {t.hasOverride && (
                    <tr>
                      <td colSpan={2} style={{ paddingTop: "0.3rem", fontFamily: "var(--font-mono)", fontSize: "0.65rem", color: "var(--accent)", fontWeight: 700, letterSpacing: "0.04em" }}>
                        Valore definitivo — da commercialista
                      </td>
                      <td colSpan={2} style={{ paddingTop: "0.3rem" }}>
                        <span className="num" style={{ color: "var(--accent)", fontWeight: 700, fontSize: "1rem" }}>
                          {formatEuro(t.ivaNetta)}
                        </span>
                        <span className="badge badge-accent" style={{ fontSize: "0.52rem", marginLeft: "0.5rem", verticalAlign: "middle" }}>confermato</span>
                      </td>
                    </tr>
                  )}
                  {t.hasOverride && t.deltaOverride !== 0 && (
                    <tr>
                      <td colSpan={4} style={{ paddingTop: "0.3rem", fontFamily: "var(--font-mono)", fontSize: "0.6rem", color: "var(--muted-2)", lineHeight: 1.5 }}>
                        Differenza {t.deltaOverride > 0 ? "+" : "−"}{formatEuro(Math.abs(t.deltaOverride))} rispetto al calcolo: in genere sono spese
                        indetraibili che il tool non distingue. Se il salto e&rsquo; inatteso, vale la pena chiedere il dettaglio.
                      </td>
                    </tr>
                  )}
                </tfoot>
              </table>
            </div>

            {/* IVA a credito dettaglio */}
            {t.ivaCredito > 0 && (
              <div style={{ padding: "0.6rem 1.5rem", background: "rgba(100,200,140,0.04)" }}>
                <div style={{ fontFamily: "var(--font-mono)", fontSize: "0.58rem", color: "var(--sage)", letterSpacing: "0.06em", textTransform: "uppercase", marginBottom: "0.3rem" }}>
                  IVA a credito — {formatEuro(t.ivaCredito)} da compensare
                </div>
                <div style={{ fontFamily: "var(--font-mono)", fontSize: "0.65rem", color: "var(--muted)", lineHeight: 1.6 }}>
                  Fatture ricevute pagate nel trimestre con IVA detraibile + abbonamenti ricorrenti con IVA.
                </div>
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Storico versamenti — anni precedenti */}
      {storicoTrimestri.length > 0 && (
        <>
          <div style={{ fontFamily: "var(--font-mono)", fontSize: "0.65rem", color: "var(--muted)", letterSpacing: "0.08em", textTransform: "uppercase", marginBottom: "0.75rem" }}>
            Storico versamenti — anni precedenti
          </div>
          <div style={{ background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: "6px", overflow: "hidden", marginBottom: "2rem" }}>
            <div className="table-scroll">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Trimestre</th>
                    <th>Periodo</th>
                    <th className="col-hide-mobile">Scadenza</th>
                    <th className="col-hide-mobile">IVA debito</th>
                    <th className="col-hide-mobile">Credito</th>
                    <th>Versato</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {storicoTrimestri.map((t, i) => {
                    const prevAnno = i > 0 ? storicoTrimestri[i - 1].anno : null;
                    const showYear = prevAnno !== t.anno;
                    return (
                      <>
                        {showYear && (
                          <tr key={`year-${t.anno}`}>
                            <td colSpan={7} style={{ padding: "0.5rem 0 0.25rem", fontFamily: "var(--font-mono)", fontSize: "0.6rem", color: "var(--muted-2)", letterSpacing: "0.1em", textTransform: "uppercase", borderTop: i > 0 ? "1px solid var(--border)" : undefined }}>
                              {t.anno}
                            </td>
                          </tr>
                        )}
                        <tr key={t.trimestre}>
                          <td style={{ fontFamily: "var(--font-mono)", fontWeight: 600, color: "var(--accent)", fontSize: "0.82rem" }}>
                            {t.trimestre}
                          </td>
                          <td style={{ fontFamily: "var(--font-mono)", fontSize: "0.7rem", color: "var(--muted)" }}>
                            {t.periodo}
                          </td>
                          <td className="col-hide-mobile" style={{ fontFamily: "var(--font-mono)", fontSize: "0.7rem", color: "var(--muted-2)" }}>
                            {t.scadenzaStr}
                          </td>
                          <td className="col-hide-mobile">
                            <span className="num" style={{ color: "var(--muted)", fontSize: "0.78rem" }}>{formatEuro(t.ivaDebito)}</span>
                          </td>
                          <td className="col-hide-mobile">
                            {t.ivaCredito > 0
                              ? <span className="num" style={{ color: "var(--sage)", fontSize: "0.78rem" }}>−{formatEuro(t.ivaCredito)}</span>
                              : <span style={{ color: "var(--muted-2)", fontSize: "0.7rem" }}>—</span>
                            }
                          </td>
                          <td>
                            <span className="num" style={{ color: "#00c864", fontWeight: 700 }}>{formatEuro(t.ivaNetta)}</span>
                          </td>
                          <td>
                            <div style={{ display: "flex", gap: "0.3rem", alignItems: "center", flexWrap: "wrap" }}>
                              <span className="badge badge-success" style={{ fontSize: "0.52rem" }}>Versata</span>
                              {t.hasOverride
                                ? <span className="badge badge-accent" style={{ fontSize: "0.52rem" }}>confermato</span>
                                : <span className="badge badge-neutral" style={{ fontSize: "0.52rem" }}>stimato</span>
                              }
                            </div>
                          </td>
                        </tr>
                      </>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr style={{ borderTop: "2px solid var(--border)" }}>
                    <td colSpan={5} style={{ paddingTop: "0.5rem", fontFamily: "var(--font-mono)", fontSize: "0.65rem", color: "var(--muted)", fontWeight: 700 }}>
                      Totale versato anni precedenti
                    </td>
                    <td colSpan={2} style={{ paddingTop: "0.5rem" }}>
                      <span className="num" style={{ color: "#00c864", fontWeight: 700, fontSize: "0.95rem" }}>
                        {formatEuro(totaleStoricoVersato)}
                      </span>
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </>
      )}

      {/* Dettaglio credito — fatture SDI */}
      {ricevuteConIVA.length > 0 && (
        <div style={{ background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: "6px", overflow: "hidden", marginBottom: "1rem" }}>
          <div style={{ padding: "0.75rem 1.5rem", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: "0.75rem" }}>
            <span style={{ fontFamily: "var(--font-mono)", fontSize: "0.65rem", color: "var(--sage)", letterSpacing: "0.06em", textTransform: "uppercase" }}>
              IVA a credito — fatture ricevute
            </span>
            <span className="badge badge-success" style={{ fontSize: "0.55rem" }}>con fattura SDI</span>
          </div>
          <div style={{ padding: "0.75rem 1.5rem" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  {["Fattura ricevuta", "Data", "Importo lordo", "IVA detraibile"].map((h) => (
                    <th key={h} style={{ fontFamily: "var(--font-mono)", fontSize: "0.6rem", color: "var(--muted-2)", letterSpacing: "0.06em", textTransform: "uppercase", textAlign: "left", paddingBottom: "0.4rem", paddingRight: "1rem" }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {ricevuteConIVA.map((f) => (
                  <tr key={f.id} style={{ borderTop: "1px solid var(--border)" }}>
                    <td style={{ padding: "0.4rem 1rem 0.4rem 0", fontSize: "0.82rem", fontWeight: 500 }}>{f.nome}</td>
                    <td style={{ padding: "0.4rem 1rem 0.4rem 0" }}><span className="num" style={{ fontSize: "0.72rem", color: "var(--muted)" }}>{f.dataFattura ? new Date(f.dataFattura).toLocaleDateString("it-IT") : "—"}</span></td>
                    <td style={{ padding: "0.4rem 1rem 0.4rem 0" }}><span className="num">{formatEuro(f.importo)}</span></td>
                    <td style={{ padding: "0.4rem 0" }}><span className="num" style={{ color: "var(--sage)", fontWeight: 600 }}>−{formatEuro(f.importoIVA)}</span></td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr style={{ borderTop: "1px solid var(--border)" }}>
                  <td colSpan={3} style={{ paddingTop: "0.5rem", fontFamily: "var(--font-mono)", fontSize: "0.65rem", color: "var(--muted)" }}>Totale IVA detraibile da fatture</td>
                  <td style={{ paddingTop: "0.5rem" }}><span className="num" style={{ color: "var(--sage)", fontWeight: 700 }}>−{formatEuro(ricevuteConIVA.reduce((s, f) => s + f.importoIVA, 0))}</span></td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}

      {/* Dettaglio credito — abbonamenti manuali */}
      {costiRicorrentiConIVA.length > 0 && (
        <div style={{ background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: "6px", overflow: "hidden", marginBottom: "1rem" }}>
          <div style={{ padding: "0.75rem 1.5rem", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: "0.75rem" }}>
            <span style={{ fontFamily: "var(--font-mono)", fontSize: "0.65rem", color: "var(--muted)", letterSpacing: "0.06em", textTransform: "uppercase" }}>
              IVA a credito — abbonamenti ricorrenti
            </span>
            <span className="badge badge-neutral" style={{ fontSize: "0.55rem" }}>manuale · senza fattura SDI</span>
          </div>
          <div style={{ padding: "0.75rem 1.5rem" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  {["Abbonamento", "Importo netto", "Aliquota", "IVA/occorrenza", "Frequenza"].map((h) => (
                    <th key={h} style={{ fontFamily: "var(--font-mono)", fontSize: "0.6rem", color: "var(--muted-2)", letterSpacing: "0.06em", textTransform: "uppercase", textAlign: "left", paddingBottom: "0.4rem", paddingRight: "1rem" }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {costiRicorrentiConIVA.map((c) => (
                  <tr key={c.label} style={{ borderTop: "1px solid var(--border)" }}>
                    <td style={{ padding: "0.4rem 1rem 0.4rem 0", fontSize: "0.82rem", fontWeight: 500 }}>{c.label}</td>
                    <td style={{ padding: "0.4rem 1rem 0.4rem 0" }}><span className="num">{formatEuro(c.importoNetto)}</span></td>
                    <td style={{ padding: "0.4rem 1rem 0.4rem 0" }}><span className="num" style={{ color: "var(--muted)" }}>{Math.round(c.aliquotaIVA * 100)}%</span></td>
                    <td style={{ padding: "0.4rem 1rem 0.4rem 0" }}><span className="num" style={{ color: "var(--sage)" }}>−{formatEuro(c.ivaPerOccorrenza)}</span></td>
                    <td style={{ padding: "0.4rem 0", fontFamily: "var(--font-mono)", fontSize: "0.7rem", color: "var(--muted)" }}>
                      {c.frequenzaMesi === 1 ? "mensile" : c.frequenzaMesi === 3 ? "trimestrale" : c.frequenzaMesi === 12 ? "annuale" : `ogni ${c.frequenzaMesi} mesi`}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr style={{ borderTop: "1px solid var(--border)" }}>
                  <td colSpan={3} style={{ paddingTop: "0.5rem", fontFamily: "var(--font-mono)", fontSize: "0.65rem", color: "var(--muted)" }}>IVA stimata anno corrente</td>
                  <td colSpan={2} style={{ paddingTop: "0.5rem" }}>
                    <span className="num" style={{ color: "var(--sage)", fontWeight: 700 }}>
                      −{formatEuro(costiRicorrentiConIVA.reduce((s, c) => s + c.ivaPerOccorrenza * (12 / c.frequenzaMesi), 0))}
                    </span>
                    <span style={{ fontFamily: "var(--font-mono)", fontSize: "0.6rem", color: "var(--muted-2)", marginLeft: "0.5rem" }}>su {new Date().getFullYear()}</span>
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function StatCard({ label, value, color, note }: { label: string; value: string; color: string; note?: string }) {
  return (
    <div className="stat-card">
      <div style={{ fontFamily: "var(--font-mono)", fontSize: "0.6rem", color: "var(--muted)", letterSpacing: "0.06em", textTransform: "uppercase", marginBottom: "0.5rem" }}>
        {label}
      </div>
      <div className="num" style={{ fontSize: "1.1rem", fontWeight: 600, color }}>
        {value}
      </div>
      {note && (
        <div style={{ fontFamily: "var(--font-mono)", fontSize: "0.58rem", color: "var(--muted-2)", marginTop: "0.3rem", lineHeight: 1.4 }}>
          {note}
        </div>
      )}
    </div>
  );
}
