/**
 * Captura de lo que suena en el PC («loopback»), SIEMPRE sin procesar (18-nov).
 *
 * Por qué: Chromium aplica a la pista de getDisplayMedia, si no se dice nada, cancelación de eco, supresión de ruido
 * y CONTROL AUTOMÁTICO DE GANANCIA (comprobado con getSettings(): autoGainControl true). En Windows ese control
 * «analógico» baja el volumen del dispositivo de captura, y en el loopback el dispositivo es la salida de los
 * altavoces: lo que bajaba era el volumen de iMelody en el mezclador de Windows cada vez que sonaba fuerte (el usuario:
 * «se baja el volumen automáticamente de la aplicación desde el mezclador de sonido»). Además la señal medida salía
 * deformada (ruido suprimido, eco restado).
 */
export const RAW_AUDIO: MediaTrackConstraints = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };

export function captureSystemAudio(): Promise<MediaStream> {
  return navigator.mediaDevices.getDisplayMedia({ video: true, audio: RAW_AUDIO });
}
