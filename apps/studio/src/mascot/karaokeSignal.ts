/**
 * «Se está cantando en el karaoke»: una señal entre ventanas (la principal y la de Dyli en el escritorio comparten
 * localStorage). El karaoke escribe la hora cada pocos segundos mientras cantas; si la app se cierra de golpe, la
 * señal caduca sola a los 12 s y Dyli no se queda sordo ni congelado.
 */
export const KARAOKE_ACTIVE_KEY = 'imelody.karaoke.active';

export function karaokeSinging(): boolean {
  try {
    return Date.now() - Number(localStorage.getItem(KARAOKE_ACTIVE_KEY) ?? 0) < 12000;
  } catch {
    return false;
  }
}
