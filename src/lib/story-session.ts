// Utility functions for managing story session data across steps

import type { IntentContext } from '@/types/intent-context';

export interface Character {
  characterId?: string;
  name: string;
  type: string;
  role?: string;
  age?: string; // New age field
  traits?: string[]; // Array of character traits (max 5)
  characteristics?: string;
  physicalDescription?: string;
  photoUrl?: string;
  photoGcsUri?: string; // Current versioned GCS path for the character photo
  photoDataUrl?: string; // Client-side only: prepared image data URL for upload
  requestPhotoAnalysis?: boolean; // Client-side only: flag to trigger photo-based analysis after creation
}

export interface StorySessionData {
  storyId: string;
  step1Data?: {
    customAuthor: string;
    dedicationMessage: string;
  };
  step2Data?: {
    text: string;
    hasImage: boolean;
    hasAudio: boolean;
    activeTab: 'text' | 'image' | 'audio';
  };
  step3Data?: {
    characters: Character[];
  };
}

type Step1Data = NonNullable<StorySessionData['step1Data']>;
const step1StorageTypes = ['sessionStorage', 'localStorage'] as const;

/**
 * Get the current story ID from localStorage
 */
export function getCurrentStoryId(): string | null {
  if (typeof window === 'undefined') return null;
  return sessionStorage.getItem('currentStoryId') ?? localStorage.getItem('currentStoryId');
}

/**
 * Set the current story ID in localStorage
 */
export function setCurrentStoryId(storyId: string): void {
  if (typeof window === 'undefined') return;
  sessionStorage.setItem('currentStoryId', storyId);
  localStorage.setItem('currentStoryId', storyId);
}

export function setStep1Data(data: Step1Data, userId: string): boolean {
  if (typeof window === 'undefined') return false;

  const savedData = JSON.stringify({ ...data, userId });
  let saved = false;
  for (const storageType of step1StorageTypes) {
    try {
      window[storageType].setItem('step1Data', savedData);
      saved = true;
    } catch {
      // One storage area can still work if the browser blocks the other.
    }
  }
  return saved;
}

export function getStep1Data(userId: string | null | undefined): Step1Data | null {
  if (!userId || typeof window === 'undefined') return null;

  for (const storageType of step1StorageTypes) {
    try {
      const savedData = window[storageType].getItem('step1Data');
      if (!savedData) continue;

      const data = JSON.parse(savedData) as (Partial<Step1Data> & { userId?: string }) | null;
      // Older entries have no owner and cannot be associated with the signed-in account.
      if (
        data?.userId === userId &&
        typeof data.customAuthor === 'string' &&
        typeof data.dedicationMessage === 'string'
      ) {
        return { customAuthor: data.customAuthor, dedicationMessage: data.dedicationMessage };
      }
    } catch {
      // Another storage area can still contain a usable draft.
    }
  }
  return null;
}

/**
 * Get step 2 data from localStorage
 */
export function getStep2Data(): StorySessionData['step2Data'] | null {
  if (typeof window === 'undefined') return null;

  const data = localStorage.getItem('step2Data');
  if (!data) return null;

  try {
    return JSON.parse(data);
  } catch (error) {
    console.error('Error parsing step2Data:', error);
    return null;
  }
}

/**
 * Set step 3 data in localStorage
 */
export function setStep3Data(data: StorySessionData['step3Data']): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem('step3Data', JSON.stringify(data));
}

/**
 * Get step 3 data from localStorage
 */
export function getStep3Data(): StorySessionData['step3Data'] | null {
  if (typeof window === 'undefined') return null;

  const data = localStorage.getItem('step3Data');
  if (!data) return null;

  try {
    return JSON.parse(data);
  } catch (error) {
    console.error('Error parsing step3Data:', error);
    return null;
  }
}

/**
 * Load existing story data for editing
 */
export async function loadExistingStoryData(storyId: string): Promise<boolean> {
  if (typeof window === 'undefined') return false;

  try {
    // Fetch story data
    const response = await fetch(`/api/my-stories/${storyId}`);
    if (!response.ok) {
      throw new Error('Failed to fetch story data');
    }

    await response.json(); // just to consume the response
    // Set the story ID
    setCurrentStoryId(storyId);

    // Load existing step data if available
    // For now, we'll focus on step 3 (characters)
    // You can extend this to load step 2 data as well

    return true;
  } catch (error) {
    console.error('Error loading existing story data:', error);
    return false;
  }
}

/**
 * Check if we're in edit mode
 */
export function isEditMode(): boolean {
  if (typeof window === 'undefined') return false;
  return localStorage.getItem('isEditMode') === 'true';
}

/**
 * Set edit mode
 */
export function setEditMode(isEdit: boolean): void {
  if (typeof window === 'undefined') return;
  if (isEdit) {
    localStorage.setItem('isEditMode', 'true');
  } else {
    localStorage.removeItem('isEditMode');
  }
}

/**
 * Clear all story session data including edit mode
 */
export function clearStorySession(): void {
  if (typeof window === 'undefined') return;

  localStorage.removeItem('currentStoryId');
  sessionStorage.removeItem('currentStoryId');
  localStorage.removeItem('step1Data');
  sessionStorage.removeItem('step1Data');
  localStorage.removeItem('step2Data');
  sessionStorage.removeItem('step2Data');
  sessionStorage.removeItem('storyTemplateJourney');
  sessionStorage.removeItem('step2Submission');
  sessionStorage.removeItem('experimentalStep2Submission');
  localStorage.removeItem('step2RelocatedInputs');
  localStorage.removeItem('genaiResults');
  localStorage.removeItem('step3Data');
  localStorage.removeItem('isEditMode');
}

/**
 * Check if we have a valid story session
 */
export function hasValidStorySession(): boolean {
  return getCurrentStoryId() !== null;
}

/**
 * Set intent context in localStorage (client-side fallback)
 * Note: Primary storage is via server-side cookies
 */
export function setIntentContext(context: IntentContext): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem('intentContext', JSON.stringify(context));
}

/**
 * Get intent context from localStorage (client-side fallback)
 * Note: Primary storage is via server-side cookies
 */
export function getIntentContext(): IntentContext | null {
  if (typeof window === 'undefined') return null;

  const data = localStorage.getItem('intentContext');
  if (!data) return null;

  try {
    return JSON.parse(data);
  } catch (error) {
    console.error('Error parsing intentContext:', error);
    return null;
  }
}

/**
 * Clear intent context from localStorage
 */
export function clearIntentContext(): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem('intentContext');
}
