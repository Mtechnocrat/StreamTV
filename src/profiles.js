import crypto from 'node:crypto';
import { MAX_USERS } from './config.js';

const AVATAR_COLORS = ['#ef4444', '#3b82f6', '#10b981', '#f59e0b'];

/**
 * Manage up to MAX_USERS (4) viewer profiles and per-profile resume progress.
 * Profiles work with zero login prompts by default; PINs are strictly optional.
 */
export class ProfileStore {
  /**
   * @param {Array<{id?: string, name: string, color?: string, pin?: string|null}>} [initialProfiles]
   */
  constructor(initialProfiles) {
    this.profiles = [];
    /** @type {Map<string, Map<string, { position: number, duration: number, updatedAt: number }>>} */
    this.progress = new Map();

    const seed = initialProfiles?.length
      ? initialProfiles.slice(0, MAX_USERS)
      : [{ id: 'profile-1', name: 'Living Room TV', color: AVATAR_COLORS[0], pin: null }];

    for (const item of seed) {
      this.createProfile(item);
    }
  }

  /**
   * List profiles without exposing raw PIN values.
   */
  list() {
    return this.profiles.map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      hasPin: Boolean(p.pin),
    }));
  }

  /**
   * @param {string} id
   */
  get(id) {
    return this.profiles.find((p) => p.id === id) || null;
  }

  /**
   * Create a new user profile up to MAX_USERS.
   * @param {{ id?: string, name: string, color?: string, pin?: string|null }} input
   */
  createProfile(input) {
    if (this.profiles.length >= MAX_USERS) {
      throw new Error(`Maximum of ${MAX_USERS} user profiles reached`);
    }
    const cleanName = String(input?.name || '').trim().slice(0, 32);
    if (!cleanName) {
      throw new Error('Profile name is required');
    }

    const id = input.id || `profile-${crypto.randomBytes(4).toString('hex')}`;
    const color = input.color || AVATAR_COLORS[this.profiles.length % AVATAR_COLORS.length];
    const pin = input.pin ? String(input.pin).trim().slice(0, 12) : null;

    const profile = { id, name: cleanName, color, pin };
    this.profiles.push(profile);
    this.progress.set(id, new Map());

    return {
      id: profile.id,
      name: profile.name,
      color: profile.color,
      hasPin: Boolean(profile.pin),
    };
  }

  /**
   * Update an existing profile's name, color, or optional PIN.
   * @param {string} id
   * @param {{ name?: string, color?: string, pin?: string|null }} updates
   */
  updateProfile(id, updates) {
    const profile = this.get(id);
    if (!profile) {
      throw new Error('Profile not found');
    }
    if (updates.name !== undefined) {
      const cleanName = String(updates.name).trim().slice(0, 32);
      if (!cleanName) throw new Error('Profile name cannot be empty');
      profile.name = cleanName;
    }
    if (updates.color !== undefined) {
      profile.color = String(updates.color);
    }
    if (updates.pin !== undefined) {
      profile.pin = updates.pin ? String(updates.pin).trim().slice(0, 12) : null;
    }
    return {
      id: profile.id,
      name: profile.name,
      color: profile.color,
      hasPin: Boolean(profile.pin),
    };
  }

  /**
   * Delete a profile (always keeps at least 1 profile).
   * @param {string} id
   */
  deleteProfile(id) {
    if (this.profiles.length <= 1) {
      throw new Error('At least one profile must remain');
    }
    const index = this.profiles.findIndex((p) => p.id === id);
    if (index === -1) {
      throw new Error('Profile not found');
    }
    this.profiles.splice(index, 1);
    this.progress.delete(id);
  }

  /**
   * Verify optional PIN for a profile. Returns true immediately if no PIN is configured.
   * @param {string} id
   * @param {string} [pin]
   * @returns {boolean}
   */
  verifyPin(id, pin = '') {
    const profile = this.get(id);
    if (!profile) return false;
    if (!profile.pin) return true;
    return profile.pin === String(pin);
  }

  /**
   * Save playback resume position for a user profile and video.
   * @param {string} profileId
   * @param {string} videoId
   * @param {number} position
   * @param {number} duration
   */
  setProgress(profileId, videoId, position, duration) {
    const profileMap = this.progress.get(profileId);
    if (!profileMap) {
      throw new Error('Profile not found');
    }
    const safePos = Math.max(0, Number(position) || 0);
    const safeDur = Math.max(0, Number(duration) || 0);
    profileMap.set(videoId, {
      position: safePos,
      duration: safeDur,
      updatedAt: Date.now(),
    });
  }

  /**
   * Get all saved progress entries for a profile as a plain object.
   * @param {string} profileId
   * @returns {Record<string, { position: number, duration: number, updatedAt: number }>}
   */
  getProgressMap(profileId) {
    const profileMap = this.progress.get(profileId);
    if (!profileMap) return {};
    return Object.fromEntries(profileMap.entries());
  }
}
