/* SPDX-License-Identifier: MPL-2.0 */
import type { Locale } from '../i18n/index';
import type { ClipboardResult } from './types';

function selectTextarea(
  textareaEl: HTMLTextAreaElement | HTMLInputElement | null | undefined,
  length: number
): void {
  if (!textareaEl) return;
  try {
    if (typeof textareaEl.focus === 'function') {
      textareaEl.focus();
    }
    if (typeof textareaEl.select === 'function') {
      textareaEl.select();
    }
    if (typeof textareaEl.setSelectionRange === 'function') {
      textareaEl.setSelectionRange(0, length);
    }
  } catch {
    // Ignore DOM selection errors in non-browser environments
  }
}

function successMessage(locale: Locale): string {
  return locale === 'en'
    ? 'Summary copied to clipboard.'
    : 'Сводка скопирована в буфер обмена.';
}

function manualSelectMessage(locale: Locale): string {
  return locale === 'en'
    ? 'Browser restricted clipboard access. The text is selected — copy it manually (Ctrl+C / Cmd+C).'
    : 'Браузер ограничил доступ к буферу обмена. Текст выделен — скопируйте его вручную (Ctrl+C / Cmd+C).';
}

export async function copyTextExplicitly(
  text: string,
  textareaEl?: HTMLTextAreaElement | HTMLInputElement | null,
  locale: Locale = 'ru',
  customSuccessMessage?: string
): Promise<ClipboardResult> {
  const okMessage = customSuccessMessage ?? successMessage(locale);
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return {
        ok: true,
        method: 'clipboard_api',
        message: okMessage,
      };
    } catch {
      // Fall through to execCommand fallback
    }
  }

  selectTextarea(textareaEl, text.length);

  if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
    try {
      const copied = document.execCommand('copy');
      if (copied) {
        return {
          ok: true,
          method: 'exec_command',
          message: okMessage,
        };
      }
    } catch {
      // Fall through to manual_select fallback
    }
  }

  selectTextarea(textareaEl, text.length);
  return {
    ok: false,
    method: 'manual_select',
    message: manualSelectMessage(locale),
  };
}
