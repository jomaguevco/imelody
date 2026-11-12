import { useState } from 'react';
import type { MidiRecorder } from '../useMidiRecorder';
import '../midi.css';

export interface RecordSettings {
  /** Clic de metrónomo con cuenta atrás de un compás. */
  metronome: boolean;
  /** Rejilla de cuantización en pulsos. */
  grid: number;
}

const SETTINGS_KEY = 'imelody.midi.record';
const GRIDS: { value: number; label: string; title: string }[] = [
  { value: 0.5, label: '1/8', title: 'Corcheas' },
  { value: 0.25, label: '1/16', title: 'Semicorcheas' },
  { value: 1 / 8, label: '1/32', title: 'Fusas' },
];

/** Ajustes de grabación recordados entre sesiones. */
export function useRecordSettings(): [RecordSettings, (s: RecordSettings) => void] {
  const [settings, setSettings] = useState<RecordSettings>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null') as Partial<RecordSettings> | null;
      return {
        metronome: saved?.metronome ?? true,
        grid: GRIDS.some((g) => g.value === saved?.grid) ? saved!.grid! : 0.25,
      };
    } catch {
      return { metronome: true, grid: 0.25 };
    }
  });
  const update = (s: RecordSettings) => {
    setSettings(s);
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
    } catch {
      /* sin almacenamiento */
    }
  };
  return [settings, update];
}

/** Botón de grabar/detener con metrónomo y rejilla. */
export function MidiRecordBar({
  recorder,
  settings,
  onSettings,
  tempo,
  disabled = false,
}: {
  recorder: MidiRecorder;
  settings: RecordSettings;
  onSettings: (s: RecordSettings) => void;
  tempo: number;
  disabled?: boolean;
}) {
  const { recording, countIn, noteCount } = recorder;
  return (
    <div className="row" style={{ gap: 10 }}>
      {recording ? (
        <button className="btn" onClick={recorder.stop}>
          <span className="midi-rec-dot square" aria-hidden="true" />
          Detener
        </button>
      ) : (
        <button className="btn" onClick={() => void recorder.start()} disabled={disabled}>
          <span className="midi-rec-dot" aria-hidden="true" />
          Grabar
        </button>
      )}
      <label className="row" style={{ gap: 6 }} title="Clic de metrónomo y un compás de cuenta atrás antes de grabar">
        <input
          type="checkbox"
          checked={settings.metronome}
          disabled={recording}
          onChange={(e) => onSettings({ ...settings, metronome: e.target.checked })}
        />
        <span className="muted" style={{ fontSize: 13 }}>Metrónomo y cuenta atrás</span>
      </label>
      <span className="muted" style={{ fontSize: 13 }}>Cuantizar</span>
      <div className="seg" role="group" aria-label="Rejilla de cuantización">
        {GRIDS.map((g) => (
          <button
            key={g.label}
            type="button"
            className={settings.grid === g.value ? 'active' : ''}
            onClick={() => onSettings({ ...settings, grid: g.value })}
            title={g.title}
          >
            {g.label}
          </button>
        ))}
      </div>
      <span className="muted" style={{ fontSize: 13 }}>
        {recording
          ? countIn > 0
            ? `Cuenta atrás: ${countIn}`
            : `Grabando a ${tempo} BPM · ${noteCount} notas`
          : ''}
      </span>
    </div>
  );
}
