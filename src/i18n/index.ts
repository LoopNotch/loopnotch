/* SPDX-License-Identifier: MPL-2.0 */
import { en, STATUS_REASONS_EN } from './en';
import { ru, STATUS_REASONS_RU } from './ru';
import type { Dictionary } from './types';

export type Locale = 'ru' | 'en';

export function detectInitialLocale(): Locale {
  if (typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('ru')) {
    return 'ru';
  }
  return 'en';
}

export function getDictionary(locale: Locale): Dictionary {
  return locale === 'ru' ? ru : en;
}

export { ru, en, STATUS_REASONS_RU, STATUS_REASONS_EN };
export type { Dictionary, AgentImportPaths } from './types';
