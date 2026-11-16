import { type AnalysisPlan, PARTS, PRESETS, type PartId, normalizePlan, planSpeed } from '../analysisPlan';

function Check({ on, locked, onToggle, label, hint, note }: { on: boolean; locked?: boolean; onToggle: () => void; label: string; hint: string; note?: string }) {
  return (
    <label className={`ana-opt ${on ? 'on' : ''} ${locked ? 'locked' : ''}`}>
      <input type="checkbox" checked={on} disabled={locked} onChange={onToggle} />
      <span>
        <strong>{label}</strong>
        <small>{note ?? hint}</small>
      </span>
    </label>
  );
}

/**
 * Qué analizar de un vídeo: casillas agrupadas y atajos. Lo que arrastra cada opción se marca solo y no se puede
 * quitar mientras haga falta (el karaoke lleva la letra; todo lleva los acordes). `done` es lo que ya se analizó
 * (al añadir cosas a un vídeo): sale marcado y bloqueado.
 */
export function AnalysisOptions({ value, onChange, done }: { value: AnalysisPlan; onChange: (p: AnalysisPlan) => void; done?: AnalysisPlan }) {
  const eff = normalizePlan(value);
  const set = (patch: Partial<AnalysisPlan>) => onChange({ ...value, ...patch });
  const togglePart = (id: PartId) => set({ parts: value.parts.includes(id) ? value.parts.filter((x) => x !== id) : [...value.parts, id] });
  const speed = planSpeed(done ? { ...value, chords: value.chords && !done.chords } : value);
  const chordsForced = eff.chords && !value.chords;
  const lyricsForced = eff.lyrics && !value.lyrics;


  return (
    <div className="ana-options">
      <div className="ana-presets">
        <span className="field-label">Rápido</span>
        {PRESETS.map((p) => (
          <button key={p.id} className="btn small ghost" onClick={() => onChange(done ? { ...p.plan, parts: [...new Set([...p.plan.parts, ...done.parts])] } : p.plan)}>{p.label}</button>
        ))}
        <button className="btn small ghost" onClick={() => onChange(done ?? { chords: false, lyrics: false, karaoke: false, parts: [], videoTab: false })}>Nada</button>
      </div>

      <div className="ana-group">
        <span className="field-label">Acordes</span>
        <Check on={eff.chords} locked={!!done?.chords || chordsForced} onToggle={() => set({ chords: !value.chords })}
          label="Acordes, tonalidad y tempo" hint="Los acordes junto al vídeo, la progresión y los compases"
          note={done?.chords ? 'Ya analizado' : chordsForced ? 'Incluido: lo necesitan las demás opciones' : undefined} />
      </div>

      <div className="ana-group">
        <span className="field-label">Cantar</span>
        <Check on={eff.lyrics} locked={!!done?.lyrics || lyricsForced} onToggle={() => set({ lyrics: !value.lyrics })}
          label="Letra con acordes" hint="La letra oficial y la que se oye en la voz"
          note={done?.lyrics ? 'Ya analizado' : lyricsForced ? 'Incluida: el karaoke la necesita' : undefined} />
        <Check on={eff.karaoke} locked={!!done?.karaoke} onToggle={() => set({ karaoke: !value.karaoke })}
          label="Karaoke" hint="Cantar encima con la bola y puntuación (incluye la letra)" note={done?.karaoke ? 'Ya analizado' : undefined} />
      </div>

      <div className="ana-group">
        <span className="field-label">Partituras y tablaturas</span>
        <div className="ana-parts">
          {PARTS.map((p) => (
            <Check key={p.id} on={eff.parts.includes(p.id)} locked={!!done?.parts.includes(p.id)} onToggle={() => togglePart(p.id)} label={p.label} hint={p.hint}
              note={done?.parts.includes(p.id) ? 'Ya analizado' : undefined} />
          ))}
        </div>
      </div>

      <div className="ana-group">
        <span className="field-label">Extra</span>
        <Check on={eff.videoTab} locked={!!done?.videoTab} onToggle={() => set({ videoTab: !value.videoTab })}
          label="Leer la tablatura del vídeo" hint="Para covers con la TAB escrita en pantalla (lento)" note={done?.videoTab ? 'Ya analizado' : undefined} />
      </div>

      <p className={`ana-speed level-${speed.level}`}>
        Siempre se separa en pistas (voz, batería, bajo, guitarra, piano y resto). Con lo elegido: <strong>{speed.label}</strong>.
      </p>
    </div>
  );
}
