import { type ChordSheet, chordLineAbove } from '@imelody/core';

/**
 * Una letra con acordes («cifrado»): cada acorde encima de la sílaba donde cambia, en letra
 * monoespaciada para que no se descuadre. `shapeOf` transforma cada acorde (transportar, cejilla).
 */
export function ChordSheetView({ sheet, shapeOf }: { sheet: ChordSheet; shapeOf?: (symbol: string) => string }) {
  return (
    <div className="chord-sheet">
      {sheet.sections.map((sec, i) => (
        <section key={i} className="chord-sheet-section">
          {sec.name && <h4>{sec.name}</h4>}
          {sec.lines.map((l, j) => {
            const line = shapeOf ? { ...l, chords: l.chords.map((c) => ({ ...c, symbol: shapeOf(c.symbol) })) } : l;
            return (
              <div key={j} className="chord-sheet-line">
                {line.chords.length > 0 && <pre className="chord-sheet-chords">{chordLineAbove(line)}</pre>}
                {(line.lyric.trim() || !line.chords.length) && <pre className="chord-sheet-lyric">{line.lyric || ' '}</pre>}
              </div>
            );
          })}
        </section>
      ))}
    </div>
  );
}
