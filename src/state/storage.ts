/** localStorage persistence. Nothing here may throw: storage can be missing, full or corrupted. */
import { STORAGE_PREFIX } from '../config';
import type { Mix, SavedSet, TimerMinutes } from '../types';
import { DEFAULT_MIX, DEFAULT_SET_ID, FACTORY_SETS } from './presets';
import { cleanSetName, isRecord, isTimerMinutes, sanitizeMix } from './sanitize';

/** Bump when the stored shape changes incompatibly; older/newer data is then ignored. */
const SCHEMA_VERSION = 1;
export const STORAGE_KEY = `${STORAGE_PREFIX}:state`;
const MAX_ID_LENGTH = 64;

/** The persisted slice of the state. Factory presets are never stored. */
export interface PersistedState {
  welcomed: boolean;
  mix: Mix;
  timerMinutes: TimerMinutes;
  userSets: SavedSet[];
  activeSetId: string | null;
  activeSetModified: boolean;
  wakeLockEnabled: boolean;
}

function firstRunState(): PersistedState {
  return {
    welcomed: false,
    mix: DEFAULT_MIX,
    timerMinutes: null,
    userSets: [],
    activeSetId: DEFAULT_SET_ID,
    activeSetModified: false,
    wakeLockEnabled: false,
  };
}

function sanitizeUserSets(raw: unknown): SavedSet[] {
  if (!Array.isArray(raw)) return [];
  const usedIds = new Set(FACTORY_SETS.map((set) => set.id));
  const sets: SavedSet[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const { id, createdAt } = item;
    if (typeof id !== 'string' || id === '' || id.length > MAX_ID_LENGTH || usedIds.has(id)) continue;
    const name = cleanSetName(item.name);
    const mix = sanitizeMix(item.mix, DEFAULT_MIX);
    if (name === '' || mix === null) continue;
    usedIds.add(id);
    sets.push({
      id,
      name,
      mix,
      factory: false,
      createdAt: typeof createdAt === 'number' && Number.isFinite(createdAt) && createdAt > 0 ? createdAt : 0,
    });
  }
  return sets;
}

/** The stored object, or null when there is none that this version can read. */
function readStored(): Record<string, unknown> | null {
  let raw: unknown;
  try {
    const text = localStorage.getItem(STORAGE_KEY);
    raw = text === null ? null : JSON.parse(text);
  } catch {
    raw = null;
  }
  return isRecord(raw) && raw.version === SCHEMA_VERSION ? raw : null;
}

/**
 * The user sets as they are in storage right now, or null when nothing readable is stored
 * (first run, storage unavailable): "no sets stored" and "cannot tell" are not the same.
 */
export function loadStoredUserSets(): SavedSet[] | null {
  const raw = readStored();
  return raw === null ? null : sanitizeUserSets(raw.sets);
}

export function loadPersisted(): PersistedState {
  const raw = readStored();
  if (raw === null) return firstRunState();

  const userSets = sanitizeUserSets(raw.sets);
  const { activeSetId: rawActiveId } = raw;
  const activeSetId =
    typeof rawActiveId === 'string' &&
    (FACTORY_SETS.some((set) => set.id === rawActiveId) || userSets.some((set) => set.id === rawActiveId))
      ? rawActiveId
      : null;

  return {
    welcomed: raw.welcomed === true,
    mix: sanitizeMix(raw.mix, DEFAULT_MIX) ?? DEFAULT_MIX,
    timerMinutes: isTimerMinutes(raw.timerMinutes) ? raw.timerMinutes : null,
    userSets,
    activeSetId,
    activeSetModified: activeSetId !== null && raw.activeSetModified === true,
    wakeLockEnabled: raw.wakeLockEnabled === true,
  };
}

/** Returns false when nothing could be written. */
export function savePersisted(state: PersistedState): boolean {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: SCHEMA_VERSION,
        welcomed: state.welcomed,
        mix: state.mix,
        timerMinutes: state.timerMinutes,
        sets: state.userSets,
        activeSetId: state.activeSetId,
        activeSetModified: state.activeSetModified,
        wakeLockEnabled: state.wakeLockEnabled,
      }),
    );
    return true;
  } catch {
    // Private mode or quota exceeded: the app keeps working, it just will not remember.
    return false;
  }
}
