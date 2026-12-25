// Decisions behind the device's optional capabilities, kept free of Homey so they can be tested.
import type { MenuSlider } from "./menu";

/** Which optional capabilities to add or remove, given what /system says the TV has (null: unknown, leave it). */
export function featureCapabilityChanges(
  features: Record<string, boolean | null>,
  has: (capabilityId: string) => boolean,
): { add: string[]; remove: string[] } {
  const add: string[] = [];
  const remove: string[] = [];
  for (const [capabilityId, supported] of Object.entries(features)) {
    if (supported === false && has(capabilityId)) remove.push(capabilityId);
    else if (supported === true && !has(capabilityId)) add.push(capabilityId);
  }
  return { add, remove };
}

/** Rounds to the slider's step and clamps to its range. */
export function snapSliderValue(slider: MenuSlider, value: number): number {
  const rounded = Math.round(value / slider.step) * slider.step;
  return Math.min(Math.max(rounded, slider.min), slider.max);
}

/**
 * The Ambilight mode to take from an ambilight/currentconfiguration poll.
 * - With the menu, the menu poll owns the mode; this poll sets nothing.
 * - On firmware with the mode quirk, a mode Homey set (cached) wins until the TV reports it.
 */
export function ambilightModeFromConfigPoll(opts: {
  menuHasAmbilight: boolean;
  reported: string | undefined;
  cached: string | null;
  osHasQuirk: boolean;
}): { mode: string | undefined; clearCache: boolean } {
  if (opts.menuHasAmbilight) return { mode: undefined, clearCache: false };
  if (!opts.osHasQuirk || !opts.cached) return { mode: opts.reported, clearCache: false };
  if (opts.reported === opts.cached) return { mode: opts.reported, clearCache: true };
  return { mode: opts.cached, clearCache: false };
}

const DEFAULT_VOLUME_MAX = 60;

export interface VolumeScale {
  min: number;
  max: number;
  /** volume_set is 0-1, Homey's standard; otherwise it is the TV's own volume. */
  percentage: boolean;
}

export function volumeScale(settings: { volumeMin?: unknown; volumeMax?: unknown; volumePercentage?: unknown }): VolumeScale {
  const rawMax = Number(settings.volumeMax);
  const max = Number.isFinite(rawMax) && rawMax > 0 ? rawMax : DEFAULT_VOLUME_MAX;
  const rawMin = Number(settings.volumeMin);
  const min = rawMin > 0 && rawMin < max ? rawMin : 0;
  return { min, max, percentage: settings.volumePercentage !== false };
}

export function volumeOptions({ min, max, percentage }: VolumeScale): { min: number; max: number; step?: number } {
  return percentage ? { min: 0, max: 1 } : { min, max, step: 1 };
}

export function fromTvVolume(volume: number, { min, max, percentage }: VolumeScale): number {
  if (!percentage) return volume;
  const fraction = Math.round(((volume - min) / (max - min)) * 100) / 100;
  return Math.min(Math.max(fraction, 0), 1);
}

export function toTvVolume(value: number, { min, max, percentage }: VolumeScale): number {
  if (!percentage) return Math.min(Math.max(Math.round(value), 0), max);
  // Above 1 comes from a Flow made for the TV's own scale; don't turn that into full volume.
  const volume = value > 1 ? value : min + value * (max - min);
  return Math.min(Math.max(Math.round(volume), min), max);
}
