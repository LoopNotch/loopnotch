/* SPDX-License-Identifier: MPL-2.0 */
import type { AgentName } from '../../core/types';
import { APP_VERSION } from '../../version';

const strokes = {
  folder:
    'M2.5 6a2 2 0 0 1 2-2h5l2.4 2.5h7.6a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2Z M3 10h18',
  repeat:
    'M3 11V9a3 3 0 0 1 3-3h14m-4-4 4 4-4 4 M21 13v2a3 3 0 0 1-3 3H4m4 4-4-4 4-4',
  layers: 'm2 7 10-5 10 5-10 5z M2 12l10 5 10-5 M2 17l10 5 10-5',
  issue: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7.7v5.1 M12 16h.01',
  ok: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M8 12l2.7 2.7L16 9.5',
  terminal: 'M4 5l7 7-7 7 M13 19h8',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v5l3 2',
  play: 'M6 4.7a.8.8 0 0 1 1.2-.7l13 7.3a.8.8 0 0 1 0 1.4l-13 7.3A.8.8 0 0 1 6 19.3Z',
  help: 'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0M9 9a3 3 0 1 1 4.6 2.5Q12 12.5 12 14M12 17h.01',
  bin: 'M3 6h18 M9 6V3h6v3 M5 6l1 14q0 1 1 1h10q1 0 1-1l1-14 M10 10v7m4-7v7',
  next: 'm9 6 6 6-6 6',
  file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6 M8 12h8 M8 16h6',
  hand: 'M9 6H5a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-4 M13 3h8v8 M21 3 10 14',
  branch:
    'M6 3v12M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0M21 6a3 3 0 1 1-6 0 3 3 0 0 1 6 0M18 9c0 6-8 3-10 7',
  panel:
    'M5 4H19a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2 M9 4v16',
  right: 'M3 12h17m-7-7 7 7-7 7',
  monitor: 'M4 4h16q2 0 2 2v10H2V6q0-2 2-2 M12 16v4 M7 20h10',
  coins: 'M12 6c4.4 0 8-1.3 8-3s-3.6-3-8-3-8 1.3-8 3 3.6 3 8 3 M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6 M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6',
  sort: 'M4 7h12 M4 12h9 M4 17h6 M17 10v9 m-3-3 3 3 3-3',
};
export function Mark({
  name,
  size = 17,
}: {
  name: keyof typeof strokes;
  size?: number;
}) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-linecap="round"
      stroke-linejoin="round"
      stroke-width="1.75"
    >
      <path d={strokes[name]} />
    </svg>
  );
}

export function Wordmark({ tagline }: { tagline?: string }) {
  return (
    <div className="wordmark" title={tagline}>
      <svg
        aria-hidden="true"
        width="32"
        height="32"
        viewBox="0 0 32 32"
        fill="none"
        stroke="currentColor"
        stroke-width="4.3"
      >
        <path d="M12 22H9a6 6 0 0 1-4.2-10.2l6-6A6 6 0 0 1 21 9v3" />
        <path d="M20 10h3a6 6 0 0 1 4.2 10.2l-6 6A6 6 0 0 1 11 23v-3" />
        <path d="m10 22 12-12" />
      </svg>
      <strong>LoopNotch</strong>
      <small>{APP_VERSION}</small>
    </div>
  );
}

export function AgentGlyph({ agent }: { agent: AgentName }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke-width="1.9"
      stroke="currentColor"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      {agent === 'Codex' && (
        <>
          <rect
            x="1"
            y="1"
            width="22"
            height="22"
            rx="6"
            fill="#2879e9"
            stroke="none"
          />
          <path d="m6 8 4 4-4 4m6 0h5" stroke="white" />
        </>
      )}
      {agent === 'Claude Code' && (
        <g stroke="#d8744c" stroke-width="2.6">
          {Array.from({ length: 6 }, (_, i) => (
            <path
              key={i}
              d="M12 2v20"
              transform={`rotate(${i * 30 + 6} 12 12)`}
            />
          ))}
        </g>
      )}
      {agent === 'OpenCode' && (
        <path
          fill-rule="evenodd"
          fill="currentColor"
          stroke="none"
          d="M2 2h20v20H2zM7 6v12h10V6z"
        />
      )}
      {agent === 'Antigravity' && (
        <path
          d="M2 19Q7 19 10 7Q12 1 14 7Q17 19 22 19"
          stroke="#8281fb"
          stroke-width="3.5"
        />
      )}
    </svg>
  );
}
