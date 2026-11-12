import { createContext, useContext, useState, type ReactNode } from 'react';

const key = (id: string) => `imelody.section.${id}`;

/**
 * Dentro de una pestaña, un apartado ya es lo único que se ve: va siempre abierto y sin flecha
 * (plegarlo dejaría la pestaña vacía). Fuera de pestañas, se pliega como siempre.
 */
export const SectionCardFlat = createContext(false);

/**
 * Un apartado plegable de la página del vídeo (progresión, instrumentos, pistas por separado…):
 * todos con el mismo marco, la misma cabecera y la misma flecha para plegarlos. Lo plegado se recuerda.
 */
export function SectionCard({
  id,
  title,
  subtitle,
  actions,
  children,
  defaultOpen = true,
}: {
  /** Para recordar si está plegado. */
  id: string;
  title: ReactNode;
  subtitle?: ReactNode;
  /** Botones de la cabecera (no pliegan el apartado al pulsarlos). */
  actions?: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const flat = useContext(SectionCardFlat);
  const [openState, setOpenState] = useState(() => {
    try {
      const v = localStorage.getItem(key(id));
      return v === null ? defaultOpen : v === 'open';
    } catch {
      return defaultOpen;
    }
  });
  const open = flat || openState;
  const toggle = () =>
    setOpenState((o) => {
      try {
        localStorage.setItem(key(id), o ? 'closed' : 'open');
      } catch {
        /* solo esta sesión */
      }
      return !o;
    });
  if (flat) {
    return (
      <section className="section-card open flat">
        {(subtitle || actions) && (
          <header className="section-card-head">
            {subtitle && <span className="section-card-sub">{subtitle}</span>}
            {actions && <div className="section-card-actions">{actions}</div>}
          </header>
        )}
        <div className="section-card-body">{children}</div>
      </section>
    );
  }
  return (
    <section className={`section-card ${open ? 'open' : 'closed'}`}>
      <header className="section-card-head">
        <button className="section-card-toggle" onClick={toggle} aria-expanded={open}>
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden className="section-card-arrow">
            <path fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" d="m9 6 6 6-6 6" />
          </svg>
          <h3>{title}</h3>
          {subtitle && <span className="section-card-sub">{subtitle}</span>}
        </button>
        {open && actions && <div className="section-card-actions">{actions}</div>}
      </header>
      {open && <div className="section-card-body">{children}</div>}
    </section>
  );
}
