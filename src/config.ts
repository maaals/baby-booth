/* ──────────────────────────────────────────────────────────────────────────
 *  BABY BOOTH · CONFIGURACIÓN
 *  Cambia aquí los nombres del regalo. No hace falta tocar nada más.
 * ────────────────────────────────────────────────────────────────────────── */

/** El DJ (quien recibe el regalo). */
export const DJ_NAME = 'TRIMI';

/** El bebé (su público más exigente). */
export const BABY_NAME = 'GALA';

/** Frase de la pantalla de bienvenida. */
export const WELCOME_MESSAGE = `Para ${DJ_NAME}, el mejor DJ de ${BABY_NAME}`;

/** Texto del botón de la pantalla de bienvenida. */
export const WELCOME_BUTTON = 'Abrir cabina';

/* ───────────────────────────── Ajustes de la app ───────────────────────── */

export const APP_NAME = 'Baby Booth';

/**
 * Opciones del temporizador de sueño, en minutos (enteros positivos). La opción
 * «sin límite» se añade sola. Mejor no más de 4 o 5: van todas en una fila y en un
 * móvil estrecho los botones se quedarían pequeños. Deja el `as const` del final.
 */
export const TIMER_OPTIONS = [15, 30, 45, 60] as const;

/** Minutos finales del temporizador durante los que el master se desvanece. */
export const FADE_OUT_MINUTES = 5;

/** Rango de BPM del latido. */
export const HEART_BPM_MIN = 50;
export const HEART_BPM_MAX = 90;
export const HEART_BPM_DEFAULT = 60;

/** Longitud máxima del nombre de un set guardado. */
export const SET_NAME_MAX_LENGTH = 24;

/** Prefijo de las claves de localStorage. */
export const STORAGE_PREFIX = 'baby-booth';

/**
 * Duración de un "minuto" del temporizador en milisegundos.
 * Abre la app con `?fast=1` para que cada minuto dure 1 segundo
 * (15 min → 15 s, fade out en los últimos 5 s). Solo para probar.
 */
export const MINUTE_MS: number =
  typeof location !== 'undefined' && new URLSearchParams(location.search).has('fast')
    ? 1_000
    : 60_000;
