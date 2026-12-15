/* SPDX-License-Identifier: MPL-2.0 */
import type { DraftEntry, DraftStore, HandoffPresetId } from './types';

interface PendingRegen {
  preset: HandoffPresetId;
  text: string;
}

export function createDraftStore(): DraftStore {
  let taskGoal = '';
  const customLabels = new Map<string, string>();
  const drafts = new Map<string, DraftEntry>();
  const pending = new Map<string, PendingRegen>();

  const cloneEntry = (entry: DraftEntry): DraftEntry => ({ ...entry });

  return {
    getTaskGoal(): string {
      return taskGoal;
    },

    setTaskGoal(goal: string): void {
      taskGoal = goal;
    },

    getCustomLabel(groupKey: string): string {
      return customLabels.get(groupKey) ?? '';
    },

    setCustomLabel(groupKey: string, label: string): void {
      if (!label) {
        customLabels.delete(groupKey);
      } else {
        customLabels.set(groupKey, label);
      }
    },

    getCustomLabelsRecord(): Record<string, string> {
      const record: Record<string, string> = {};
      for (const [k, v] of customLabels.entries()) {
        record[k] = v;
      }
      return record;
    },

    getDraft(draftKey: string): DraftEntry | null {
      const existing = drafts.get(draftKey);
      return existing ? cloneEntry(existing) : null;
    },

    syncGenerated(draftKey: string, preset: HandoffPresetId, generatedText: string) {
      const existing = drafts.get(draftKey);

      if (!existing) {
        const entry: DraftEntry = {
          text: generatedText,
          baseText: generatedText,
          isDirty: false,
          preset,
        };
        drafts.set(draftKey, entry);
        pending.delete(draftKey);
        return {
          entry: cloneEntry(entry),
          pendingRegeneration: false,
          pendingText: null,
        };
      }

      if (!existing.isDirty) {
        const entry: DraftEntry = {
          text: generatedText,
          baseText: generatedText,
          isDirty: false,
          preset,
        };
        drafts.set(draftKey, entry);
        pending.delete(draftKey);
        return {
          entry: cloneEntry(entry),
          pendingRegeneration: false,
          pendingText: null,
        };
      }

      // Dirty draft: NEVER overwrite manual edits silently
      if (generatedText !== existing.baseText || preset !== existing.preset) {
        pending.set(draftKey, { preset, text: generatedText });
        return {
          entry: cloneEntry(existing),
          pendingRegeneration: true,
          pendingText: generatedText,
        };
      }

      pending.delete(draftKey);
      return {
        entry: cloneEntry(existing),
        pendingRegeneration: false,
        pendingText: null,
      };
    },

    updateManualText(draftKey: string, preset: HandoffPresetId, text: string): DraftEntry {
      const existing = drafts.get(draftKey);
      const baseText = existing ? existing.baseText : text;
      const entryPreset = existing ? existing.preset : preset;
      const isDirty = text !== baseText;
      const entry: DraftEntry = {
        text,
        baseText,
        isDirty,
        preset: entryPreset,
      };
      drafts.set(draftKey, entry);
      if (!isDirty) {
        pending.delete(draftKey);
      }
      return cloneEntry(entry);
    },

    applyRegeneration(draftKey: string): DraftEntry | null {
      const next = pending.get(draftKey);
      if (!next) {
        return null;
      }
      const entry: DraftEntry = {
        text: next.text,
        baseText: next.text,
        isDirty: false,
        preset: next.preset,
      };
      drafts.set(draftKey, entry);
      pending.delete(draftKey);
      return cloneEntry(entry);
    },

    keepManualEdits(draftKey: string): void {
      const next = pending.get(draftKey);
      const existing = drafts.get(draftKey);
      if (next && existing) {
        existing.baseText = next.text;
        existing.preset = next.preset;
        existing.isDirty = existing.text !== existing.baseText;
      }
      pending.delete(draftKey);
    },

    resetToGenerated(draftKey: string): DraftEntry | null {
      const next = pending.get(draftKey);
      const existing = drafts.get(draftKey);
      if (!existing && !next) {
        return null;
      }
      const targetText = next ? next.text : existing!.baseText;
      const targetPreset = next ? next.preset : existing!.preset;
      const entry: DraftEntry = {
        text: targetText,
        baseText: targetText,
        isDirty: false,
        preset: targetPreset,
      };
      drafts.set(draftKey, entry);
      pending.delete(draftKey);
      return cloneEntry(entry);
    },

    hasPendingRegeneration(draftKey: string): boolean {
      return pending.has(draftKey);
    },

    clearAll(): void {
      taskGoal = '';
      customLabels.clear();
      drafts.clear();
      pending.clear();
    },
  };
}
