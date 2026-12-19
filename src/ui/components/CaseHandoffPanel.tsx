/* SPDX-License-Identifier: MPL-2.0 */
import { useEffect, useState } from 'preact/hooks';
import type { CommandGroup } from '../../core/types';
import {
  buildCaseHandoff,
  type DraftStore,
  type HandoffPresetId,
} from '../../handoff/index';
import type { Dictionary, Locale } from '../../i18n/index';
import { buildNextStepSummary } from '../utils';
import { HandoffEditor } from './HandoffEditor';
import { Mark } from './Marks';

interface CaseHandoffPanelProps {
  isDemo: boolean;
  group: CommandGroup;
  externalCandidateCount?: number;
  externalDispatchErrorCount?: number;
  draftStore: DraftStore;
  taskGoal: string;
  onTaskGoalChange: (goal: string) => void;
  customLabel: string;
  onCustomLabelChange: (groupKey: string, label: string) => void;
  resetNonce: number;
  locale: Locale;
  dict: Dictionary;
}

export function CaseHandoffPanel({
  isDemo,
  group,
  externalCandidateCount = 0,
  externalDispatchErrorCount = 0,
  draftStore,
  taskGoal,
  onTaskGoalChange,
  customLabel,
  onCustomLabelChange,
  resetNonce,
  locale,
  dict,
}: CaseHandoffPanelProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [preset, setPreset] = useState<HandoffPresetId>('brief');

  useEffect(() => {
    setIsOpen(false);
    setPreset('brief');
  }, [resetNonce]);

  const handoff = isOpen
    ? buildCaseHandoff(group, preset, {
        taskGoal,
        customLabel,
        locale,
        externalCandidateCount,
        externalDispatchErrorCount,
      })
    : null;

  const nextStepText =
    isDemo && group.cmd === 'pytest tests/test_auth.py -q'
      ? dict.caseDetail.demoNextStepAuth
      : isDemo && group.cmd === 'pytest tests/test_import.py -q'
        ? dict.caseDetail.demoNextStepImport
        : buildNextStepSummary(group, locale);

  return (
    <section
      className="case-handoff-panel"
      aria-label={dict.handoffPanel.ariaLabel}
    >
      <div className="case-handoff-trigger-row">
        <div className="suggestion">
          <h3>{dict.handoffPanel.nextStepHeading}</h3>
          <p>{nextStepText}</p>
        </div>
        <button
          type="button"
          className={`btn ${isOpen ? 'btn-ghost' : 'btn-accent-outline'}`}
          aria-expanded={isOpen}
          title={dict.actions.handoffCase}
          onClick={(e) => {
            const panel = e.currentTarget.closest('section');
            setIsOpen(!isOpen);
            if (!isOpen)
              requestAnimationFrame(() =>
                panel?.scrollIntoView({ block: 'start' })
              );
          }}
        >
          <Mark name="hand" size={16} />
          <span>
            {isOpen ? dict.handoffPanel.collapse : dict.handoffPanel.expand}
          </span>
        </button>
      </div>

      {isOpen && handoff && (
        <div className="case-handoff-body">
          <HandoffEditor
            draftStore={draftStore}
            draftKey={`case:${group.key}`}
            preset={preset}
            onPresetChange={setPreset}
            generatedText={handoff.text}
            taskGoal={taskGoal}
            onTaskGoalChange={onTaskGoalChange}
            showCustomLabelInput
            customLabel={customLabel}
            onCustomLabelChange={(val) => onCustomLabelChange(group.key, val)}
            resetNonce={resetNonce}
            compact
            locale={locale}
            dict={dict}
          />
        </div>
      )}
    </section>
  );
}
