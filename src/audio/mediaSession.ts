/**
 * Media Session: title and play/pause on the lock screen, the notification shade, media
 * keys and headset buttons. Every function is a no-op where the API does not exist.
 */
import { APP_NAME } from '../config';
import type { MediaSessionHandlers, MediaSessionInfo } from './api';

function session(): MediaSession | null {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return null;
  return navigator.mediaSession ?? null;
}

function iconUrl(file: string): string {
  const path = `${import.meta.env.BASE_URL}icons/${file}`;
  try {
    // Absolute URL: the OS fetches the artwork outside the page's context.
    return new URL(path, document.baseURI).href;
  } catch {
    return path;
  }
}

let everPlayed = false;
let lastMetadataKey = '';

export function initMediaSession(handlers: MediaSessionHandlers): void {
  const media = session();
  if (!media) return;
  const bind = (action: MediaSessionAction, handler: () => void): void => {
    try {
      media.setActionHandler(action, () => {
        try {
          handler();
        } catch {
          /* a failing handler must not surface in the OS controls */
        }
      });
    } catch {
      /* this browser does not know the action */
    }
  };
  bind('play', handlers.play);
  bind('pause', handlers.pause);
  bind('stop', handlers.stop);
}

export function updateMediaSession(info: MediaSessionInfo): void {
  const media = session();
  if (!media) return;

  const key = `${info.title}\n${info.subtitle}`;
  if (key !== lastMetadataKey && typeof MediaMetadata !== 'undefined') {
    try {
      media.metadata = new MediaMetadata({
        title: info.title,
        artist: info.subtitle,
        album: APP_NAME,
        artwork: [
          { src: iconUrl('icon-192.png'), sizes: '192x192', type: 'image/png' },
          { src: iconUrl('icon-512.png'), sizes: '512x512', type: 'image/png' },
        ],
      });
      // Rebuilding identical metadata makes some notifications flicker.
      lastMetadataKey = key;
    } catch {
      /* metadata is cosmetic */
    }
  }

  if (info.playing) everPlayed = true;
  try {
    // 'paused' (not 'none') after a stop keeps the lock-screen controls, so playback can
    // be resumed from there; before the first play there is nothing to control yet.
    media.playbackState = info.playing ? 'playing' : everPlayed ? 'paused' : 'none';
  } catch {
    /* ignored */
  }
}
