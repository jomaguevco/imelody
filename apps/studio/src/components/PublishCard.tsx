/**
 * Publicación automática de seguridad: el viernes 20 de noviembre de 2026 el repositorio de iMelody se hace
 * público (por si el autor no pudiera seguir con el proyecto), salvo que se cancele aquí. Solo aparece si en este
 * equipo está GitHub CLI con la sesión del autor.
 */
import { useEffect, useState } from 'react';

interface PublishBridge {
  status(): Promise<{ available: boolean; repo?: string; date?: string; visibility?: string; cancelled?: boolean; error?: string }>;
  setCancelled(cancelled: boolean): Promise<boolean>;
}
const bridge = (): PublishBridge | null => (window as unknown as { imelodyDesktop?: { publish?: PublishBridge } }).imelodyDesktop?.publish ?? null;

export function PublishCard() {
  const [st, setSt] = useState<Awaited<ReturnType<PublishBridge['status']>> | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = () => void bridge()?.status().then(setSt).catch(() => setSt(null));
  useEffect(refresh, []);
  if (!st?.available) return null;
  const isPublic = st.visibility === 'PUBLIC';
  const toggle = async () => {
    setBusy(true);
    try {
      await bridge()!.setCancelled(!st.cancelled);
    } finally {
      setBusy(false);
      refresh();
    }
  };
  return (
    <div className="publish-card" title={`Repositorio ${st.repo}`}>
      <span className="publish-title">Publicación automática</span>
      <span className="publish-state">
        {isPublic ? 'El repositorio ya es público.' : st.cancelled ? 'Cancelada: el código sigue privado.' : 'Programada: viernes 20 de noviembre.'}
      </span>
      {!isPublic && (
        <button className="publish-btn" disabled={busy} onClick={() => void toggle()}>
          {busy ? '…' : st.cancelled ? 'Reactivar' : 'Cancelar la publicación'}
        </button>
      )}
    </div>
  );
}
