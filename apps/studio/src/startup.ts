/**
 * Lo que puede esperar a que acabe la pantalla de carga (18-nov, fluidez). Abrir el micrófono y la captura del sonido
 * del PC (el «di Dyli») bloqueaba el proceso principal de Electron ~0,5 s (permiso + arranque del dispositivo de
 * captura) justo a mitad de la carga: la ventana dejaba de refrescarse y la animación se quedaba congelada.
 */
const SPLASH_MS = 4600;

/** Se resuelve cuando ya terminó la pantalla de carga y el navegador está libre. */
export function afterStartup(): Promise<void> {
  const left = SPLASH_MS - performance.now();
  return new Promise((resolve) => {
    const idle = () => {
      const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
      if (ric) ric(() => resolve(), { timeout: 1500 });
      else resolve();
    };
    if (left > 0) window.setTimeout(idle, left);
    else idle();
  });
}
