/* SPDX-License-Identifier: MPL-2.0 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const enginePath = path.join(__dirname, 'dist', 'loopnotch-engine.cjs');
assert.ok(fs.existsSync(enginePath), 'dist/loopnotch-engine.cjs must exist (run npm run build)');
const engine = require(enginePath);

const f = (n) => fs.readFileSync(path.join(__dirname, 'examples', n), 'utf8');
const [cod, cla, op, ag] = [
  '01-codex.jsonl',
  '02-claude.jsonl',
  '03-opencode.json',
  '04-antigravity.jsonl',
].map(f);

const parse = (s, i = 1) => engine.parse(s, i).events;
const g = (arr, join = false) => engine.analyzeCompat(arr, join).values;

// --- 16 original baseline checks (preserved verbatim) ---
let ev = [cod, cla, op, ag].flatMap((t, i) => parse(t, i + 1));
assert.equal(ev.length, 4);
assert.equal(g(ev).length, 1);
assert.ok(g(ev)[0].match && g(ev)[0].cross && g(ev)[0].last.ok);
assert.equal(g(ev.concat(ev))[0].runs.length, 4);
assert.equal(g([ev[0], { ...ev[1], dir: '/different' }]).length, 2);
assert.equal(g([ev[0], { ...ev[1], dir: '/different' }], true).length, 1);
assert.equal(g([ev[0], { ...ev[1], output: 'different error' }])[0].match, false);
assert.equal(g([ev[0], { ...ev[1], cmd: 'pytest -q other' }]).length, 2);
assert.equal(parse(cod.replace('Process exited with code 1', 'unavailable'))[0].ok, null);
assert.equal(parse(ag.replace('Command exited with code 0.', ''))[0].ok, null);
assert.equal(parse(ag.replace('"step_index": 2', '"step_index": 3')).length, 0);
assert.equal(parse(cla.replace('"is_error": true', '"is_error": false'))[0].ok, true);
assert.equal(parse(cod.replace('code 1', 'code 0'))[0].ok, true);
assert.equal(parse(op.replace('"exit": 1', '"exitCode": 0'))[0].ok, true);
assert.equal(engine.parse('not-json\n' + cod, 1).bad, 1);
assert.equal(parse(cod.split('\n').slice(0, 2).join('\n')).length, 0);
assert.equal(g(ev.slice(0, 3))[0].last.ok, false);

// --- LoopNotch 0.2 regression checks ---
// 1. Codex empty output JSON does not fall back to raw JSON string
const codEmpty = [
  JSON.stringify({ type: 'session_meta', payload: { id: 's-empty', cwd: '/proj' } }),
  JSON.stringify({
    timestamp: '2026-12-15T08:00:00Z',
    type: 'response_item',
    payload: { type: 'function_call', name: 'exec_command', call_id: 'c1', arguments: '{"cmd":"false"}' },
  }),
  JSON.stringify({
    timestamp: '2026-12-15T08:00:01Z',
    type: 'response_item',
    payload: { type: 'function_call_output', call_id: 'c1', output: JSON.stringify({ output: '', metadata: { exit_code: 1 } }) },
  }),
].join('\n');
const codEmptyEvents = parse(codEmpty);
assert.equal(codEmptyEvents.length, 1);
assert.equal(codEmptyEvents[0].output, '');
assert.equal(codEmptyEvents[0].ok, false);

// 2. Antigravity empty output ("No output from the command.") stays empty and does not match as identical error
const agNoOut = [
  JSON.stringify({
    step_index: 1,
    type: 'PLANNER_RESPONSE',
    created_at: '2026-12-15T08:00:00Z',
    tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test', Cwd: '/proj' } }],
  }),
  JSON.stringify({
    step_index: 2,
    type: 'GENERIC',
    status: 'DONE',
    created_at: '2026-12-15T08:00:05Z',
    content: 'Command exited with code 1.\n\nNo output from the command.',
  }),
].join('\n');
const agNoOutEv = parse(agNoOut);
assert.equal(agNoOutEv[0].output, '');
assert.equal(g([agNoOutEv[0], { ...agNoOutEv[0], uid: 'step1@L99', startedAt: agNoOutEv[0].startedAt + 1000, t: agNoOutEv[0].startedAt + 1000 }])[0].match, false);

// 3. Antigravity truncated_fields, CANCELED, /rewind, and background task_id
const agEdge = [
  JSON.stringify({
    step_index: 1,
    type: 'PLANNER_RESPONSE',
    model: 'gemini-4-neon-high',
    created_at: '2026-12-15T08:01:00Z',
    tool_calls: [{ name: 'run_command', args: { CommandLine: 'pytest -q', Cwd: '/proj' } }],
  }),
  JSON.stringify({
    step_index: 2,
    type: 'GENERIC',
    status: 'DONE',
    truncated_fields: ['content'],
    created_at: '2026-12-15T08:01:02Z',
    content: 'Command exited with code 1.\n\nCommand output:\nTruncated error...',
  }),
  JSON.stringify({
    step_index: 2,
    type: 'PLANNER_RESPONSE',
    created_at: '2026-12-15T08:02:00Z',
    tool_calls: [{ name: 'run_command', args: { CommandLine: 'pytest -q', Cwd: '/proj' } }],
  }),
  JSON.stringify({
    step_index: 3,
    type: 'GENERIC',
    status: 'CANCELED',
    created_at: '2026-12-15T08:02:03Z',
    content: 'Canceled by user',
  }),
  JSON.stringify({
    step_index: 4,
    type: 'PLANNER_RESPONSE',
    created_at: '2026-12-15T08:03:00Z',
    tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm run build', Cwd: '/proj' } }],
  }),
  JSON.stringify({
    step_index: 5,
    type: 'GENERIC',
    status: 'RUNNING',
    created_at: '2026-12-15T08:03:01Z',
    content: 'Tool is running as a background task with task id: conv-1/task-9',
  }),
  JSON.stringify({
    step_index: 6,
    type: 'SYSTEM_MESSAGE',
    status: 'DONE',
    created_at: '2026-12-15T08:03:20Z',
    content: 'Task id "conv-1/task-9" finished with result:\nCommand exited with code 0.\n\nCommand output:\nbuilt ok',
  }),
].join('\n');
const agEdgeRes = engine.parseLogContent(agEdge, 1, 'transcript.jsonl');
assert.equal(agEdgeRes.events.length, 3);
assert.equal(agEdgeRes.events[0].outputTruncated, true);
assert.equal(agEdgeRes.events[1].status, 'canceled');
assert.equal(agEdgeRes.events[2].status, 'ok');
assert.equal(agEdgeRes.events[2].output, 'built ok');

// 4. Handoff safety: no raw commands, paths, secrets, sessionIds, or models in default brief / prompt
const secretReport = engine.analyze([
  {
    ...ev[0],
    cmd: 'curl -H "Authorization: Bearer sk-secret1234567890abcdef" https://internal.local/api',
    cwd: '/home/alice/private-repo',
    sessionId: 'Codex/secret-session-999',
    model: 'gpt-5-secret',
    output: 'sk-proj-secretvalue12345678901234567890 failed',
  },
  {
    ...ev[1],
    cmd: 'curl -H "Authorization: Bearer sk-secret1234567890abcdef" https://internal.local/api',
    cwd: '/home/alice/private-repo',
    sessionId: 'Claude Code/secret-session-888',
    model: 'claude-secret',
    output: 'sk-proj-secretvalue12345678901234567890 failed',
  },
]);
const handoffBrief = engine.buildCaseHandoff(secretReport.groups[0], 'brief').text;
assert.ok(!handoffBrief.includes('sk-secret'));
assert.ok(!handoffBrief.includes('sk-proj-'));
assert.ok(!handoffBrief.includes('/home/alice/private-repo'));
assert.ok(!handoffBrief.includes('secret-session'));
assert.ok(!handoffBrief.includes('gpt-5-secret'));
assert.ok(handoffBrief.includes('команда 1'));

// 5. Secret detector flags secrets without echoing the secret value
const scan = engine.detectSecrets('Bearer abcdefghijklmnop12345 sk-test1234567890abcdefghij');
assert.equal(scan.hasFindings, true);
assert.ok(!JSON.stringify(scan).includes('sk-test1234567890abcdefghij'));
assert.ok(!JSON.stringify(scan).includes('abcdefghijklmnop12345'));

// 6. Built LoopNotch.html strict CSP & offline check
const htmlPath = path.join(__dirname, 'LoopNotch.html');
assert.ok(fs.existsSync(htmlPath), 'LoopNotch.html must exist');
const builtHtml = fs.readFileSync(htmlPath, 'utf8');
assert.ok(builtHtml.includes("default-src 'none'"));
assert.ok(builtHtml.includes('LoopNotch'));

// --- LoopNotch 0.3 regression checks ---
// 7. isVerificationCommand rejects non-verifiers and accepts actual runners
assert.equal(engine.isVerificationCommand('npx vitest run'), true);
assert.equal(engine.isVerificationCommand('cat test'), false);
assert.equal(engine.isVerificationCommand('rm -rf build'), false);
assert.equal(engine.isVerificationCommand('npm run dev'), false);

// 8. Branch-aware cross_branch_unconfirmed & CheckFreshness
const t0 = 1700000000000;
const branchReport = engine.analyzeCompat([
  { cmd: 'pytest', t: t0, startedAt: t0, completedAt: t0 + 1000, ok: false, output: 'err', gitBranch: 'main', gitCommit: 'aaa1111' },
  { cmd: 'pytest', t: t0 + 2000, startedAt: t0 + 2000, completedAt: t0 + 3000, ok: true, output: 'ok', gitBranch: 'feat', gitCommit: 'bbb2222' },
]).report;
assert.equal(branchReport.groups[0].classification, 'cross_branch_unconfirmed');
assert.equal(branchReport.groups[0].successOnDifferentBranch, true);
assert.equal(branchReport.projects[0].checks[0].freshness, 'matches_known_version');
assert.equal(branchReport.projects[0].checks[0].uncommittedCaveat, true);

// 9. Codex CommandExecution + Antigravity multi-tool + English locale
const ceRes = engine.parseLogContent(
  JSON.stringify({
    timestamp: '2026-12-15T09:00:10Z',
    type: 'event_msg',
    payload: {
      type: 'item_completed',
      item: {
        id: 'ce-cjs',
        type: 'CommandExecution',
        command: ['/usr/bin/bash', '-lc', 'npm test'],
        cwd: '/demo/sample',
        duration: { secs: 2, nanos: 0 },
        exit_code: 0,
        aggregated_output: 'ok',
      },
    },
  }),
  1,
  'codex.jsonl',
  0,
  'en'
);
assert.equal(ceRes.events.length, 1);
assert.equal(ceRes.events[0].cmd, 'npm test');
assert.equal(engine.parseLogContent('', 1, 'empty.jsonl', 0, 'en').format, 'Format not recognized');

// --- LoopNotch 0.3.1 regression checks ---
// 10. Dotted Git branches in git status -sb (with and without upstream)
const dottedLog = [
  JSON.stringify({ type: 'session_meta', payload: { id: 's1', cwd: '/demo/sample' } }),
  JSON.stringify({ timestamp: '2026-12-15T08:02:00Z', type: 'response_item', payload: { type: 'function_call', name: 'exec_command', call_id: 'r1', arguments: '{"cmd":"git status -sb"}' } }),
  JSON.stringify({ timestamp: '2026-12-15T08:03:00Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'r1', output: 'Process exited with code 0\nOutput:\n## release/1.2...origin/release/1.2' } }),
  JSON.stringify({ timestamp: '2026-12-15T08:04:00Z', type: 'response_item', payload: { type: 'function_call', name: 'exec_command', call_id: 'r2', arguments: '{"cmd":"pytest"}' } }),
  JSON.stringify({ timestamp: '2026-12-15T08:05:00Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'r2', output: 'Process exited with code 1\nOutput:\nbad' } }),
  JSON.stringify({ type: 'session_meta', payload: { id: 's2', cwd: '/demo/sample' } }),
  JSON.stringify({ timestamp: '2026-12-15T08:06:00Z', type: 'response_item', payload: { type: 'function_call', name: 'exec_command', call_id: 'r3', arguments: '{"cmd":"git status -sb"}' } }),
  JSON.stringify({ timestamp: '2026-12-15T08:07:00Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'r3', output: 'Process exited with code 0\nOutput:\n## release/1.3' } }),
  JSON.stringify({ timestamp: '2026-12-15T08:08:00Z', type: 'response_item', payload: { type: 'function_call', name: 'exec_command', call_id: 'r4', arguments: '{"cmd":"pytest"}' } }),
  JSON.stringify({ timestamp: '2026-12-15T08:09:00Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'r4', output: 'Process exited with code 0\nOutput:\nok' } }),
].join('\n');
const dottedReport = engine.analyze(engine.parseLogContent(dottedLog, 1, 'dotted.jsonl').events);
const dottedPytest = dottedReport.groups.find((gr) => gr.cmd === 'pytest');
assert.deepEqual(dottedPytest.branches, ['release/1.2', 'release/1.3']);
assert.equal(dottedPytest.classification, 'cross_branch_unconfirmed');
assert.equal(dottedPytest.successOnDifferentBranch, true);

// 11. Unknown branch on passing run must not claim different branch
const unknownPassReport = engine.analyzeCompat([
  { dir: '/proj', sid: 's1', cmd: 'pytest', t: t0, startedAt: t0, completedAt: t0 + 1000, ok: false, output: 'err', gitBranch: 'feature', gitCommit: 'bbbb111' },
  { dir: '/proj', sid: 's2', cmd: 'pytest', t: t0 + 2000, startedAt: t0 + 2000, completedAt: t0 + 3000, ok: true, output: 'ok', gitBranch: null, gitCommit: null },
]).report;
assert.equal(unknownPassReport.groups[0].successOnDifferentBranch, false);
assert.equal(unknownPassReport.groups[0].recoveryBranchComparison, 'unknown');
assert.equal(unknownPassReport.groups[0].recoveryBranchMissingSide, 'pass');
const unknownBriefRu = engine.buildCaseHandoff(unknownPassReport.groups[0], 'brief', { locale: 'ru' }).text;
assert.ok(!unknownBriefRu.includes('на другой ветке'));
assert.ok(unknownBriefRu.includes('ветку успешного запуска установить нельзя'));

// 12. Known different branch handoff uses unambiguous wording without current-branch assumption and passes RU grammar
const knownBriefRu = engine.buildCaseHandoff(branchReport.groups[0], 'brief', { locale: 'ru' }).text;
assert.ok(!knownBriefRu.includes('текущей ветки'));
assert.ok(knownBriefRu.includes('Для ветки, на которой произошла ошибка, исправление не подтверждено'));
assert.ok(!knownBriefRu.includes('повтори только команда 1'));
assert.ok(knownBriefRu.includes('повтори только команду 1'));

// 13. Short vs full SHA matching
const shaMatchReport = engine.analyzeCompat([
  { cmd: 'pytest', t: t0, startedAt: t0, completedAt: t0 + 1000, ok: true, output: 'ok', gitBranch: 'main', gitCommit: 'abcdef1' },
  { cmd: 'git rev-parse HEAD', t: t0 + 2000, startedAt: t0 + 2000, completedAt: t0 + 3000, ok: true, output: 'ok', gitBranch: 'main', gitCommit: 'abcdef1234567890abcdef1234567890abcdef12' },
]).report;
assert.equal(shaMatchReport.projects[0].checks[0].freshness, 'matches_known_version');

// --- LoopNotch 0.4.0 regression checks ---
// 14. Adapter session-ID provenance (explicit vs file_hash)
const provCodex = engine.parseLogContent(cod, 1, '01-codex.jsonl');
assert.equal(provCodex.events[0].rawSessionId, 'session-1');
assert.equal(provCodex.events[0].sessionIdSource, 'explicit');
assert.equal(provCodex.events[0].fileHash, provCodex.fileHash);
const provFallback = engine.parseLogContent(cod.split('\n').slice(1).join('\n'), 1, 'no-meta.jsonl');
assert.equal(provFallback.events[0].rawSessionId, null);
assert.equal(provFallback.events[0].sessionIdSource, 'file_hash');

// 15. ccusage candidate detection excludes OpenCode and detects unified/non-unified shapes
assert.equal(engine.detectCcusageCandidate(op, '03-opencode.json').isCandidate, false);
assert.equal(engine.detectCcusageCandidate(JSON.stringify({ session: [] }), 'ccusage-session.json').shape, 'unified_session');
assert.equal(engine.detectCcusageCandidate(JSON.stringify({ sessions: [] }), 'claude.json').shape, 'focused_sessions');
assert.equal(engine.parseCcusageContent(JSON.stringify({ sessions: [] }), 'claude.json').errorCode, 'unsupported_shape');

// 16. Strict Codex ID normalization & small non-zero USD formatting
assert.equal(
  engine.normalizeCodexSessionId('2026/12/15/rollout-2026-12-15T08-04-00-00000004-1111-4000-8000-111111111114'),
  '00000004-1111-4000-8000-111111111114'
);
assert.equal(engine.normalizeCodexSessionId('foo-00000004-1111-4000-8000-111111111114'), null);
assert.equal(engine.normalizeCodexSessionId('00000004-1111-4000-8000'), null);
assert.equal(engine.formatUsd(0.00001), '$0.00001');
assert.equal(engine.formatUsd(0.08998500000000001), '$0.089985');

// 17. Priority tutorial demo matches 4 unique sessions, flips priority in open_checks_first, and leaks zero spend to handoff
const tutDemo = engine.createPriorityTutorialDemo();
const tutReport = engine.analyze(tutDemo.events, false);
const tutMatch = engine.matchCcusageToReport(tutReport, tutDemo.ccusageReport);
assert.equal(tutMatch.matchedSessionCount, 4);
assert.equal(tutMatch.totalTokens, 75300);
assert.ok(Math.abs(tutMatch.usdTotal - 0.1749) < 1e-6);
assert.equal(tutMatch.ignoredOtherSourceRowCount, 1);
const tutSorted = engine.sortGroupsWithCcusage(tutReport.groups, tutMatch, 'open_checks_first');
assert.equal(tutReport.groups[0].cmd, 'pytest tests/test_csv_export.py -q');
assert.equal(tutSorted[0].cmd, 'pytest tests/test_checkout_auth.py -q');
assert.equal(tutSorted[2].cmd, 'npm run typecheck');
const tutBrief = engine.buildCaseHandoff(tutSorted[0], 'brief', { locale: 'en' }).text;
assert.ok(!tutBrief.includes('69,800') && !tutBrief.includes('0.1614') && !tutBrief.includes('$'));

// 18. FAIL -> silent git switch -> PASS resets both branch and commit and keeps check open
const silentSwitchLog = [
  JSON.stringify({
    type: 'session_meta',
    payload: {
      id: 's-silent-switch',
      cwd: '/demo/sample',
      git: { branch: 'feat/auth', commit_hash: '1111111aaaa' },
    },
  }),
  JSON.stringify({ timestamp: '2026-12-15T10:00:00Z', type: 'response_item', payload: { type: 'function_call', name: 'exec_command', call_id: 'c1', arguments: '{"cmd":"pytest"}' } }),
  JSON.stringify({ timestamp: '2026-12-15T10:00:02Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: 'Process exited with code 1\nOutput:\nAssertionError' } }),
  JSON.stringify({ timestamp: '2026-12-15T10:00:10Z', type: 'response_item', payload: { type: 'function_call', name: 'exec_command', call_id: 'c2', arguments: '{"cmd":"git switch -q main"}' } }),
  JSON.stringify({ timestamp: '2026-12-15T10:00:11Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'c2', output: 'Process exited with code 0\nOutput:\n' } }),
  JSON.stringify({ timestamp: '2026-12-15T10:00:20Z', type: 'response_item', payload: { type: 'function_call', name: 'exec_command', call_id: 'c3', arguments: '{"cmd":"pytest"}' } }),
  JSON.stringify({ timestamp: '2026-12-15T10:00:22Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'c3', output: 'Process exited with code 0\nOutput:\n1 passed' } }),
].join('\n');
const silentSwitchReport = engine.analyze(engine.parseLogContent(silentSwitchLog, 1, 'silent-switch.jsonl').events);
const silentPytest = silentSwitchReport.groups.find((gr) => gr.cmd === 'pytest');
const silentSwitchCmd = silentSwitchReport.groups.find((gr) => gr.cmd === 'git switch -q main');
assert.equal(silentSwitchCmd.runs[0].gitBranch, null);
assert.equal(silentSwitchCmd.runs[0].gitCommit, null);
assert.equal(silentPytest.runs[0].gitBranch, 'feat/auth');
assert.equal(silentPytest.runs[0].gitCommit, '1111111aaaa');
assert.equal(silentPytest.runs[1].gitBranch, null);
assert.equal(silentPytest.runs[1].gitCommit, null);
assert.equal(silentSwitchReport.projects[0].latestGitBranch, null);
assert.equal(silentSwitchReport.projects[0].latestGitCommit, null);
assert.equal(silentPytest.recoveredAfterFailure, false);
assert.equal(silentPytest.recoveryBranchComparison, 'unknown');
assert.equal(silentPytest.recoveryBranchMissingSide, 'pass');
assert.equal(silentPytest.freshness, 'version_unknown');
assert.equal(engine.isOpenVerificationGroup(silentPytest), true);
const silentSel = engine.getDefaultSelection(silentSwitchReport);
assert.deepEqual(silentSel.selectedGroupKeys, [silentPytest.key]);
const silentBriefRu = engine.buildCaseHandoff(silentPytest, 'brief', { locale: 'ru' }).text;
assert.ok(!silentBriefRu.includes('feat/auth'));
assert.ok(!silentBriefRu.includes('на другой ветке'));
assert.ok(silentBriefRu.includes('ветку успешного запуска установить нельзя'));

// --- LoopNotch 0.4.1 regression checks ---
// 19. Verified check metadata preserves unknown branch & handoff qualifies last successful check
const silentWithFailReport = engine.analyze([
  ...engine.parseLogContent(silentSwitchLog, 1, 'silent-switch.jsonl').events,
  {
    agent: 'Codex',
    sessionId: 'Codex/s-silent-switch',
    callId: 'c4',
    cwd: '/demo/sample',
    cmd: 'npm run lint',
    startedAt: Date.parse('2026-12-15T10:00:30Z'),
    completedAt: Date.parse('2026-12-15T10:00:31Z'),
    t: Date.parse('2026-12-15T10:00:30Z'),
    status: 'error',
    statusReason: 'exit_nonzero',
    ok: false,
    output: 'lint error',
    outputTruncated: false,
    model: null,
    fileSlot: 1,
    fileName: 'silent-switch.jsonl',
    callRef: 'Line 8',
    resultRef: 'Line 8',
  },
]);
const lintCase = silentWithFailReport.groups.find((gr) => gr.cmd === 'npm run lint');
assert.equal(lintCase.projectLastVerifiedCheck.gitBranch, null);
assert.equal(lintCase.projectLastVerifiedCheck.freshness, 'version_unknown');
const lintBriefEn = engine.buildCaseHandoff(lintCase, 'brief', { locale: 'en' }).text;
assert.ok(lintBriefEn.includes('branch unknown, relevance unconfirmed'));

// 20. OpenCode V2 export parsing (assistant content[] tool calls + top-level shell message)
const opV2 = JSON.stringify({
  info: { id: 'oc-v2', location: { directory: '/demo/v2' } },
  messages: [
    {
      id: 'm1',
      type: 'assistant',
      time: { created: 1767036010000 },
      content: [
        {
          type: 'tool',
          id: 't1',
          name: 'shell',
          state: {
            status: 'completed',
            input: { command: 'pytest -q' },
            content: [{ type: 'text', text: '1 failed' }, { type: 'text', text: 'Exit code: 1' }],
            metadata: { exit: 1 },
          },
          time: { created: 1767036010000, completed: 1767036011000 },
        },
      ],
    },
    {
      id: 'm2',
      type: 'shell',
      shellID: 'sh_2',
      command: 'pytest -q',
      status: 'exited',
      exit: 0,
      output: { output: '1 passed' },
      time: { created: 1767036020000, completed: 1767036021000 },
    },
  ],
});
const opV2Res = engine.parseLogContent(opV2, 1, 'opencode-v2.json');
assert.equal(opV2Res.events.length, 2);
assert.equal(opV2Res.events[0].status, 'error');
assert.equal(opV2Res.events[1].status, 'ok');
assert.equal(opV2Res.events[1].cwd, '/demo/v2');

// --- LoopNotch 0.4.2 regression checks ---
// 21. Compound, semicolon, trailing --, literal shell wrapper, and guard cases (all 15 audit patterns + compound-sha)
function runSwitchScenario(switchCmd, exitCode, switchOutput, commitHash) {
  const log = [
    JSON.stringify({
      timestamp: '2026-12-01T10:00:00Z',
      type: 'session_meta',
      payload: {
        id: 'atlas-1',
        cwd: '/atlas',
        git: Object.assign(
          { branch: 'feat/auth-refresh' },
          commitHash ? { commit_hash: commitHash } : {}
        ),
      },
    }),
    JSON.stringify({
      timestamp: '2026-12-01T10:00:01Z',
      type: 'response_item',
      payload: { type: 'function_call', name: 'exec_command', call_id: 'a', arguments: '{"cmd":"pytest -q"}' },
    }),
    JSON.stringify({
      timestamp: '2026-12-01T10:00:02Z',
      type: 'response_item',
      payload: { type: 'function_call_output', call_id: 'a', output: 'Process exited with code 1\nOutput:\nFAILED' },
    }),
    JSON.stringify({
      timestamp: '2026-12-01T10:00:03Z',
      type: 'response_item',
      payload: { type: 'function_call', name: 'exec_command', call_id: 'b', arguments: JSON.stringify({ cmd: switchCmd }) },
    }),
    JSON.stringify({
      timestamp: '2026-12-01T10:00:04Z',
      type: 'response_item',
      payload: { type: 'function_call_output', call_id: 'b', output: `Process exited with code ${exitCode}\nOutput:\n${switchOutput || ''}` },
    }),
    JSON.stringify({
      timestamp: '2026-12-01T10:00:05Z',
      type: 'response_item',
      payload: { type: 'function_call', name: 'exec_command', call_id: 'c', arguments: '{"cmd":"pytest -q"}' },
    }),
    JSON.stringify({
      timestamp: '2026-12-01T10:00:06Z',
      type: 'response_item',
      payload: { type: 'function_call_output', call_id: 'c', output: 'Process exited with code 0\nOutput:\n1 passed' },
    }),
  ].join('\n');
  const rep = engine.analyze(engine.parseLogContent(log, 1, 'scenario.jsonl').events);
  const g = rep.groups.find((gr) => gr.cmd === 'pytest -q');
  return { rep, g };
}

for (const [cmd, exitCode, out, expBranch] of [
  ['git switch -q main', 0, '', null],
  ['git -C /atlas switch -q main', 0, '', null],
  ['git -C . switch -q main', 0, '', null],
  ['git switch -q -- main', 0, '', null],
  ['git switch -q main && git branch --show-current', 0, 'main', 'main'],
  ['git switch -q main && echo ready', 0, 'ready', null],
  ['git switch -q main; echo ready', 0, 'ready', null],
  ['git checkout main --', 0, '', null],
  ['bash -lc "git switch -q main"', 0, '', null],
  ['git switch -q main && false', 1, '', null],
  ['git switch -q main && pytest -q', 1, '', null],
]) {
  const { rep, g } = runSwitchScenario(cmd, exitCode, out);
  assert.equal(g.runs[1].gitBranch || null, expBranch, cmd);
  assert.equal(g.runs[1].gitCommit || null, null, cmd);
  assert.equal(rep.projects[0].latestGitBranch || null, expBranch, cmd);
  assert.equal(rep.projects[0].latestGitCommit || null, null, cmd);
  assert.equal(g.recoveredAfterFailure, false, cmd);
  assert.equal(engine.isOpenVerificationGroup(g), true, cmd);
}

for (const [cmd, exitCode] of [
  ["echo 'git switch -q main'", 0],
  ['git checkout -- file', 0],
  ['git switch -q missing-branch', 128],
  ['false && git switch -q main', 1],
]) {
  const { g } = runSwitchScenario(cmd, exitCode, '');
  assert.equal(g.runs[1].gitBranch, 'feat/auth-refresh', cmd);
  assert.equal(g.recoveredAfterFailure, true, cmd);
  assert.equal(engine.isOpenVerificationGroup(g), false, cmd);
}

// 22. compound-sha: resets both branch and SHA and never claims matching/same-branch in handoff
const compoundSha = runSwitchScenario(
  'git switch -q main && false',
  1,
  '',
  '9fb62f671c96c02889428c0a1849287dcdfa3697'
);
assert.equal(compoundSha.g.runs[0].gitCommit, '9fb62f671c96c02889428c0a1849287dcdfa3697');
assert.equal(compoundSha.g.runs[1].gitBranch, null);
assert.equal(compoundSha.g.runs[1].gitCommit, null);
assert.equal(compoundSha.g.freshness, 'version_unknown');
assert.equal(compoundSha.g.recoveredAfterFailure, false);
assert.equal(engine.isOpenVerificationGroup(compoundSha.g), true);
const compoundShaBriefRu = engine.buildCaseHandoff(compoundSha.g, 'brief', { locale: 'ru' }).text;
assert.ok(!compoundShaBriefRu.includes('совпадает известная версия кода'));
assert.ok(!compoundShaBriefRu.includes('та же ветка, коммит неизвестен'));

// 23. Two known commits on same branch & late-completing event protection
const sameBranchOlder = engine.analyzeCompat([
  { cmd: 'pytest -q', t: t0, startedAt: t0, completedAt: t0 + 500, ok: true, output: 'ok', gitBranch: 'main', gitCommit: 'aaa1111' },
  { cmd: 'git rev-parse HEAD', t: t0 + 1000, startedAt: t0 + 1000, completedAt: t0 + 1100, ok: true, output: 'bbb2222', gitBranch: 'main', gitCommit: 'bbb2222' },
]).report;
const sameBranchOlderPytest = sameBranchOlder.groups.find((g) => g.cmd === 'pytest -q');
assert.equal(sameBranchOlderPytest.freshness, 'different_commit');
assert.equal(engine.isOpenVerificationGroup(sameBranchOlderPytest), true);

const sameBranchFixed = engine.analyzeCompat([
  { cmd: 'pytest -q', t: t0, startedAt: t0, completedAt: t0 + 500, ok: false, output: 'err', gitBranch: 'main', gitCommit: 'aaa1111' },
  { cmd: 'pytest -q', t: t0 + 1000, startedAt: t0 + 1000, completedAt: t0 + 1500, ok: true, output: 'ok', gitBranch: 'main', gitCommit: 'bbb2222' },
]).report;
assert.equal(sameBranchFixed.groups[0].recoveredAfterFailure, true);
assert.equal(sameBranchFixed.groups[0].freshness, 'matches_known_version');

const lateSwitchReport = engine.analyzeCompat([
  { sid: 's-late', dir: '/repo', cmd: 'npm run lint', t: t0, startedAt: t0, completedAt: t0 + 5000, ok: true, output: 'ok', gitBranch: 'feat/auth', gitCommit: 'aaa1111', gitSource: 'session_meta' },
  { sid: 's-late', dir: '/repo', cmd: 'git switch -q main && git branch --show-current', t: t0 + 1000, startedAt: t0 + 1000, completedAt: t0 + 1500, ok: true, output: 'main', gitBranch: 'feat/auth', gitCommit: 'aaa1111', gitSource: 'session_meta' },
  { sid: 's-late', dir: '/repo', cmd: 'pytest -q', t: t0 + 2000, startedAt: t0 + 2000, completedAt: t0 + 2500, ok: true, output: 'ok', gitBranch: 'feat/auth', gitCommit: 'aaa1111', gitSource: 'session_meta' },
]).report;
assert.equal(lateSwitchReport.projects[0].latestGitBranch, 'main');
assert.equal(lateSwitchReport.projects[0].latestGitCommit, null);

// --- LoopNotch 0.5.0 regression checks ---
// 24. mcp__pilot__run queued receipt stays unconfirmed external candidate (never PASS/FAIL or skipped)
const pilotMixed = [
  JSON.stringify({ sessionId: '03-mixed', cwd: '/work/example', gitBranch: 'feat/demo', timestamp: '2026-12-17T10:00:00Z', type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tool0', name: 'Bash', input: { command: 'dotnet test --project Example.Tests' } }] } }),
  JSON.stringify({ sessionId: '03-mixed', cwd: '/work/example', gitBranch: 'feat/demo', timestamp: '2026-12-17T10:00:01Z', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool0', is_error: true, content: '2 tests failed' }] } }),
  JSON.stringify({ sessionId: '03-mixed', cwd: '/work/example', gitBranch: 'feat/demo', timestamp: '2026-12-17T10:01:00Z', type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tool1', name: 'mcp__pilot__run', input: { command: ['dotnet', 'test', '--project', 'Example.Tests'], cwd: 'src' } }] } }),
  JSON.stringify({ sessionId: '03-mixed', cwd: '/work/example', gitBranch: 'feat/demo', timestamp: '2026-12-17T10:01:01Z', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool1', is_error: false, content: 'job j1 queued' }] } }),
].join('\n');
const pilotMixedRes = engine.parseLogContent(pilotMixed, 1, '03-mixed.jsonl', 0, 'en');
assert.equal(pilotMixedRes.events.length, 1);
assert.equal(pilotMixedRes.skip, 0);
assert.equal(pilotMixedRes.unconfirmedExternalCalls, 1);
assert.equal(pilotMixedRes.diagnostic.status, 'ok');
const pilotMixedReport = engine.analyze(pilotMixedRes.events);
const pilotMixedEval = engine.evaluateReviewFindings(pilotMixedReport, { externalCandidates: pilotMixedRes.externalCandidates });
assert.equal(pilotMixedEval.singleRunOpenCount, 1);
assert.equal(pilotMixedEval.externalCandidateCount, 1);
const pilotTop = engine.selectTopNextAction(pilotMixedEval, pilotMixedReport);
assert.equal(pilotTop.finding.ruleId, 'LN-R04-unconfirmed-outcome');
assert.ok(!JSON.stringify(pilotMixedEval).includes('dotnet test'));

// 25. mcp__pilot__run-only yields 0 shell commands and 2 external unconfirmed candidates
const pilotOnly = [
  JSON.stringify({ sessionId: '04-mcp-only', cwd: '/work/example', gitBranch: 'feat/demo', timestamp: '2026-12-17T10:00:00Z', type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tool0', name: 'mcp__pilot__run', input: { command: ['dotnet', 'test', '--project', 'Example.Tests'], cwd: 'src' } }] } }),
  JSON.stringify({ sessionId: '04-mcp-only', cwd: '/work/example', gitBranch: 'feat/demo', timestamp: '2026-12-17T10:00:01Z', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool0', is_error: false, content: 'job j0 queued' }] } }),
  JSON.stringify({ sessionId: '04-mcp-only', cwd: '/work/example', gitBranch: 'feat/demo', timestamp: '2026-12-17T10:01:00Z', type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tool1', name: 'mcp__pilot__run', input: { command: ['dotnet', 'test', '--project', 'Example.Tests'], cwd: 'src' } }] } }),
  JSON.stringify({ sessionId: '04-mcp-only', cwd: '/work/example', gitBranch: 'feat/demo', timestamp: '2026-12-17T10:01:01Z', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool1', is_error: false, content: 'job j1 queued' }] } }),
].join('\n');
const pilotOnlyRes = engine.parseLogContent(pilotOnly, 1, '04-mcp-only.jsonl', 0, 'en');
assert.equal(pilotOnlyRes.events.length, 0);
assert.equal(pilotOnlyRes.skip, 0);
assert.equal(pilotOnlyRes.unconfirmedExternalCalls, 2);
assert.equal(pilotOnlyRes.diagnostic.status, 'no_commands');
const pilotOnlyEval = engine.evaluateReviewFindings(engine.analyze([]), { externalCandidates: pilotOnlyRes.externalCandidates });
assert.equal(pilotOnlyEval.externalFindings.length, 1);
assert.equal(pilotOnlyEval.externalFindings[0].ruleId, 'LN-R05-external-unconfirmed');

// --- LoopNotch 0.5.0 Codex review regression checks (P0.1-P0.3, P1.1-P1.3) ---
function claudeLine(sessionId, cwd, gitBranch, timestamp, role, content) {
  return JSON.stringify({
    ...(sessionId !== undefined ? { sessionId } : {}),
    ...(cwd !== undefined ? { cwd } : {}),
    ...(gitBranch !== undefined ? { gitBranch } : {}),
    timestamp,
    type: role,
    message: { role, content },
  });
}

// 26. P0.1: race, race2, cwd, normal, and same-session same-cwd ambiguous collision
{
  const raceLog = [
    claudeLine('02-other-branch', '/work/example', 'feat/demo', '2026-12-17T10:00:00Z', 'assistant', [{ type: 'tool_use', id: 'tool0', name: 'Bash', input: { command: 'dotnet test --project Example.Tests' } }]),
    claudeLine('04-mcp-only', '/work/example', 'feat/demo', '2026-12-17T10:00:00Z', 'assistant', [{ type: 'tool_use', id: 'tool0', name: 'mcp__pilot__run', input: { command: ['dotnet', 'test', '--project', 'Example.Tests'], cwd: 'src' } }]),
    claudeLine('04-mcp-only', '/work/example', 'feat/demo', '2026-12-17T10:00:01Z', 'user', [{ type: 'tool_result', tool_use_id: 'tool0', is_error: false, content: 'job j0 queued' }]),
    claudeLine('02-other-branch', '/work/example', 'feat/demo', '2026-12-17T10:00:01Z', 'user', [{ type: 'tool_result', tool_use_id: 'tool0', is_error: true, content: '2 tests failed' }]),
  ].join('\n');
  const raceParsed = engine.parseBatch([{ name: 'race.jsonl', size: Buffer.byteLength(raceLog), text: raceLog }], 'en');
  assert.equal(raceParsed.events.length, 1);
  assert.equal(raceParsed.events[0].status, 'error');
  assert.equal(raceParsed.events[0].output, '2 tests failed');
  assert.equal(raceParsed.externalCandidates.length, 1);
  assert.equal(raceParsed.externalCandidates[0].outcome, 'queued');

  const race2Log = [
    claudeLine('02-other-branch', '/work/example', 'feat/demo', '2026-12-17T10:00:00Z', 'assistant', [{ type: 'tool_use', id: 'tool0', name: 'Bash', input: { command: 'dotnet test --project Example.Tests' } }]),
    claudeLine('04-mcp-only', '/work/example', 'feat/demo', '2026-12-17T10:00:00Z', 'assistant', [{ type: 'tool_use', id: 'tool0', name: 'mcp__pilot__run', input: { command: ['dotnet', 'test', '--project', 'Example.Tests'], cwd: 'src' } }]),
    claudeLine('04-mcp-only', '/work/example', 'feat/demo', '2026-12-17T10:00:01Z', 'user', [{ type: 'tool_result', tool_use_id: 'tool0', is_error: false, content: 'job j0 queued' }]),
  ].join('\n');
  const race2Parsed = engine.parseBatch([{ name: 'race2.jsonl', size: Buffer.byteLength(race2Log), text: race2Log }], 'en');
  assert.equal(race2Parsed.events.length, 0);
  assert.equal(race2Parsed.externalCandidates.length, 1);
  assert.equal(race2Parsed.externalCandidates[0].outcome, 'queued');

  const cwdLog = [
    claudeLine('02-other-branch', '/work/example', 'feat/demo', '2026-12-17T10:00:00Z', 'assistant', [{ type: 'tool_use', id: 'tool0', name: 'Bash', input: { command: 'dotnet test --project Example.Tests' } }]),
    claudeLine('02-other-branch', '/work/other', 'feat/demo', '2026-12-17T10:00:00Z', 'assistant', [{ type: 'tool_use', id: 'tool0', name: 'mcp__pilot__run', input: { command: ['dotnet', 'test', '--project', 'Example.Tests'], cwd: 'src' } }]),
    claudeLine('02-other-branch', '/work/other', 'feat/demo', '2026-12-17T10:00:01Z', 'user', [{ type: 'tool_result', tool_use_id: 'tool0', is_error: false, content: 'job j0 queued' }]),
    claudeLine('02-other-branch', '/work/example', 'feat/demo', '2026-12-17T10:00:01Z', 'user', [{ type: 'tool_result', tool_use_id: 'tool0', is_error: true, content: '2 tests failed' }]),
  ].join('\n');
  const cwdParsed = engine.parseBatch([{ name: 'cwd.jsonl', size: Buffer.byteLength(cwdLog), text: cwdLog }], 'en');
  assert.equal(cwdParsed.events.length, 1);
  assert.equal(cwdParsed.events[0].status, 'error');
  assert.equal(cwdParsed.events[0].cwd, '/work/example');
  assert.equal(cwdParsed.externalCandidates.length, 1);
  assert.equal(cwdParsed.externalCandidates[0].outcome, 'queued');

  const normalLog = [
    claudeLine('02-other-branch', '/work/example', 'feat/demo', '2026-12-17T10:00:00Z', 'assistant', [{ type: 'tool_use', id: 'tool0', name: 'Bash', input: { command: 'dotnet test --project Example.Tests' } }]),
    claudeLine('02-other-branch', '/work/example', 'feat/demo', '2026-12-17T10:00:01Z', 'user', [{ type: 'tool_result', tool_use_id: 'tool0', is_error: true, content: '2 tests failed' }]),
    claudeLine('04-mcp-only', '/work/example', 'feat/demo', '2026-12-17T10:00:00Z', 'assistant', [{ type: 'tool_use', id: 'tool0', name: 'mcp__pilot__run', input: { command: ['dotnet', 'test', '--project', 'Example.Tests'], cwd: 'src' } }]),
    claudeLine('04-mcp-only', '/work/example', 'feat/demo', '2026-12-17T10:00:01Z', 'user', [{ type: 'tool_result', tool_use_id: 'tool0', is_error: false, content: 'job j0 queued' }]),
  ].join('\n');
  const normalParsed = engine.parseBatch([{ name: 'normal.jsonl', size: Buffer.byteLength(normalLog), text: normalLog }], 'en');
  assert.equal(normalParsed.events.length, 1);
  assert.equal(normalParsed.events[0].status, 'error');
  assert.equal(normalParsed.externalCandidates.length, 1);
  assert.equal(normalParsed.externalCandidates[0].outcome, 'queued');

  const sameCwdAmbLog = [
    claudeLine('amb-s', '/work/example', 'feat/demo', '2026-12-17T10:00:00Z', 'assistant', [{ type: 'tool_use', id: 'dup', name: 'Bash', input: { command: 'pytest -q' } }]),
    claudeLine('amb-s', '/work/example', 'feat/demo', '2026-12-17T10:00:00Z', 'assistant', [{ type: 'tool_use', id: 'dup', name: 'mcp__pilot__run', input: { command: ['pytest', '-q'] } }]),
    claudeLine('amb-s', '/work/example', 'feat/demo', '2026-12-17T10:00:01Z', 'user', [{ type: 'tool_result', tool_use_id: 'dup', is_error: false, content: '10 passed' }]),
  ].join('\n');
  const sameCwdAmbParsed = engine.parseBatch([{ name: 'amb.jsonl', size: Buffer.byteLength(sameCwdAmbLog), text: sameCwdAmbLog }], 'en');
  assert.equal(sameCwdAmbParsed.events.length, 1);
  assert.equal(sameCwdAmbParsed.events[0].status, 'unknown');
  assert.equal(sameCwdAmbParsed.events[0].statusReason, 'ambiguous');
  assert.equal(sameCwdAmbParsed.events[0].ok, null);
  assert.equal(sameCwdAmbParsed.externalCandidates.length, 1);
  assert.equal(sameCwdAmbParsed.externalCandidates[0].outcome, 'unpaired_request');
}

// 27. P0.2: nobranch, A -> B -> A return (no bleed), project isolation, Codex multi-session isolation
{
  const nobranchLog = [
    claudeLine('02-other-branch', '/work/example', 'feat/demo', '2026-12-17T10:00:00Z', 'assistant', [{ type: 'tool_use', id: 'tool0', name: 'Bash', input: { command: 'dotnet test --project Example.Tests' } }]),
    claudeLine('02-other-branch', '/work/example', 'feat/demo', '2026-12-17T10:00:01Z', 'user', [{ type: 'tool_result', tool_use_id: 'tool0', is_error: true, content: '2 tests failed' }]),
    claudeLine('isolated-new-session', '/work/example', undefined, '2026-12-17T10:01:00Z', 'assistant', [{ type: 'tool_use', id: 'tool1', name: 'Bash', input: { command: 'dotnet test --project Example.Tests' } }]),
    claudeLine('isolated-new-session', '/work/example', undefined, '2026-12-17T10:01:01Z', 'user', [{ type: 'tool_result', tool_use_id: 'tool1', is_error: false, content: '38 tests passed' }]),
  ].join('\n');
  const nbParsed = engine.parseBatch([{ name: 'nobranch.jsonl', size: Buffer.byteLength(nobranchLog), text: nobranchLog }], 'en');
  assert.equal(nbParsed.events[0].gitBranch, 'feat/demo');
  assert.equal(nbParsed.events[1].gitBranch || null, null);
  const nbReport = engine.analyze(nbParsed.events);
  assert.equal(nbReport.groups[0].recoveryBranchComparison, 'unknown');
  assert.equal(nbReport.groups[0].recoveredAfterFailure, false);
  assert.equal(engine.isOpenVerificationGroup(nbReport.groups[0]), true);

  const abaLog = [
    claudeLine('sA', '/work/example', 'feat/alpha', '2026-12-17T10:00:00Z', 'assistant', [{ type: 'tool_use', id: 'a1', name: 'Bash', input: { command: 'pytest -q' } }]),
    claudeLine('sA', '/work/example', 'feat/alpha', '2026-12-17T10:00:01Z', 'user', [{ type: 'tool_result', tool_use_id: 'a1', is_error: true, content: '1 failed' }]),
    claudeLine('sB', '/work/example', 'feat/beta', '2026-12-17T10:00:10Z', 'assistant', [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'echo b' } }]),
    claudeLine('sB', '/work/example', 'feat/beta', '2026-12-17T10:00:11Z', 'user', [{ type: 'tool_result', tool_use_id: 'b1', is_error: false, content: 'b' }]),
    claudeLine('sA', '/work/example', undefined, '2026-12-17T10:00:20Z', 'assistant', [{ type: 'tool_use', id: 'a2', name: 'Bash', input: { command: 'pytest -q' } }]),
    claudeLine('sA', '/work/example', undefined, '2026-12-17T10:00:21Z', 'user', [{ type: 'tool_result', tool_use_id: 'a2', is_error: false, content: '1 passed' }]),
  ].join('\n');
  const abaParsed = engine.parseBatch([{ name: 'aba.jsonl', size: Buffer.byteLength(abaLog), text: abaLog }], 'en');
  const sARuns = abaParsed.events.filter((e) => e.cmd === 'pytest -q');
  assert.equal(sARuns[0].gitBranch, 'feat/alpha');
  assert.equal(sARuns[1].gitBranch, 'feat/alpha');

  const projectLog = [
    claudeLine('02-other-branch', '/work/example', 'feat/demo', '2026-12-17T10:00:00Z', 'assistant', [{ type: 'tool_use', id: 'tool0', name: 'Bash', input: { command: 'dotnet test --project Example.Tests' } }]),
    claudeLine('02-other-branch', '/work/example', 'feat/demo', '2026-12-17T10:00:01Z', 'user', [{ type: 'tool_result', tool_use_id: 'tool0', is_error: true, content: '2 tests failed' }]),
    claudeLine('isolated-new-session', '/work/other', undefined, '2026-12-17T10:01:00Z', 'assistant', [{ type: 'tool_use', id: 'tool1', name: 'Bash', input: { command: 'dotnet test --project Example.Tests' } }]),
    claudeLine('isolated-new-session', '/work/other', undefined, '2026-12-17T10:01:01Z', 'user', [{ type: 'tool_result', tool_use_id: 'tool1', is_error: false, content: '38 tests passed' }]),
  ].join('\n');
  const projectParsed = engine.parseBatch([{ name: 'project.jsonl', size: Buffer.byteLength(projectLog), text: projectLog }], 'en');
  assert.equal(projectParsed.events[0].gitBranch, 'feat/demo');
  assert.equal(projectParsed.events[1].gitBranch || null, null);
  const projectReport = engine.analyze(projectParsed.events);
  assert.equal(projectReport.groups.length, 2);
  assert.deepEqual(projectReport.groups.map((g) => g.classification), ['single_run', 'single_run']);

  const codexIso = [
    JSON.stringify({ type: 'session_meta', payload: { id: 'cx-a', cwd: '/work/one', git: { branch: 'feat/cx-a', commit_hash: '1111111111111111111111111111111111111111' } } }),
    JSON.stringify({ timestamp: '2026-12-17T10:00:00Z', type: 'response_item', payload: { type: 'function_call', call_id: 'c1', name: 'exec_command', arguments: '{"cmd":"pytest -q"}' } }),
    JSON.stringify({ type: 'session_meta', payload: { id: 'cx-b', cwd: '/work/two' } }),
    JSON.stringify({ timestamp: '2026-12-17T10:00:01Z', type: 'response_item', payload: { type: 'function_call', call_id: 'c1', name: 'exec_command', arguments: '{"cmd":"pytest -q"}' } }),
    JSON.stringify({ timestamp: '2026-12-17T10:00:03Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: 'Process exited with code 0\nOutput:\npass' } }),
    JSON.stringify({ type: 'session_meta', payload: { id: 'cx-a', cwd: '/work/one' } }),
    JSON.stringify({ timestamp: '2026-12-17T10:00:02Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: 'Process exited with code 1\nOutput:\nfail' } }),
  ].join('\n');
  const cxParsed = engine.parseBatch([{ name: 'cx-iso.jsonl', size: Buffer.byteLength(codexIso), text: codexIso }], 'en');
  assert.equal(cxParsed.events.length, 2);
  const cxA = cxParsed.events.find((e) => e.rawSessionId === 'cx-a');
  const cxB = cxParsed.events.find((e) => e.rawSessionId === 'cx-b');
  assert.equal(cxA.status, 'error');
  assert.equal(cxA.gitBranch, 'feat/cx-a');
  assert.equal(cxB.status, 'ok');
  assert.equal(cxB.gitBranch || null, null);
  assert.equal(cxB.gitCommit || null, null);
}

// 28. P0.3: control vs control2 identical ambiguous_order + proven single-session sequential tie-break
{
  const mkControl = (secondSid) => [
    claudeLine('02-other-branch', '/work/example', 'feat/demo', '2026-12-17T10:00:00Z', 'assistant', [{ type: 'tool_use', id: 'tool0', name: 'Bash', input: { command: 'dotnet test --project Example.Tests' } }]),
    claudeLine('02-other-branch', '/work/example', 'feat/demo', '2026-12-17T10:00:01Z', 'user', [{ type: 'tool_result', tool_use_id: 'tool0', is_error: true, content: '2 tests failed' }]),
    claudeLine(secondSid, '/work/example', 'feat/demo', '2026-12-17T10:00:00Z', 'assistant', [{ type: 'tool_use', id: 'tool1', name: 'Bash', input: { command: 'dotnet test --project Example.Tests' } }]),
    claudeLine(secondSid, '/work/example', 'feat/demo', '2026-12-17T10:00:01Z', 'user', [{ type: 'tool_result', tool_use_id: 'tool1', is_error: false, content: '38 tests passed' }]),
  ].join('\n');
  const c1Text = mkControl('distinct');
  const c2Text = mkControl('000-distinct');
  const c1Parsed = engine.parseBatch([{ name: 'control.jsonl', size: Buffer.byteLength(c1Text), text: c1Text }], 'en');
  const c2Parsed = engine.parseBatch([{ name: 'control2.jsonl', size: Buffer.byteLength(c2Text), text: c2Text }], 'en');
  const c1Rep = engine.analyze(c1Parsed.events);
  const c2Rep = engine.analyze(c2Parsed.events);
  assert.equal(c1Rep.groups[0].classification, 'ambiguous_order');
  assert.equal(c2Rep.groups[0].classification, 'ambiguous_order');
  assert.equal(c1Rep.groups[0].hasAmbiguousOrder, true);
  assert.equal(c2Rep.groups[0].hasAmbiguousOrder, true);
  assert.equal(c1Rep.groups[0].recoveredAfterFailure, false);
  assert.equal(c2Rep.groups[0].recoveredAfterFailure, false);
  assert.equal(engine.isOpenVerificationGroup(c1Rep.groups[0]), true);
  assert.equal(engine.isOpenVerificationGroup(c2Rep.groups[0]), true);
  const c1Eval = engine.evaluateReviewFindings(c1Rep);
  const c2Eval = engine.evaluateReviewFindings(c2Rep);
  const c1Amb = c1Eval.findings.find((f) => f.reasonCode === 'ambiguous_run_order');
  const c2Amb = c2Eval.findings.find((f) => f.reasonCode === 'ambiguous_run_order');
  assert.ok(c1Amb && c1Amb.ruleId === 'LN-R04-unconfirmed-outcome');
  assert.ok(c2Amb && c2Amb.ruleId === 'LN-R04-unconfirmed-outcome');
  assert.equal(c1Amb.evidenceRefs.length, 2);
  assert.equal(c2Amb.evidenceRefs.length, 2);
  assert.equal(
    engine.buildCaseHandoff(c1Rep.groups[0], 'brief', { locale: 'en' }).text,
    engine.buildCaseHandoff(c2Rep.groups[0], 'brief', { locale: 'en' }).text
  );
  assert.equal(
    engine.buildCaseHandoff(c1Rep.groups[0], 'brief', { locale: 'ru' }).text,
    engine.buildCaseHandoff(c2Rep.groups[0], 'brief', { locale: 'ru' }).text
  );

  // Equal-timestamp proven single-session same-file sequential order (reversed callIds)
  const seqTieLog = [
    claudeLine('seq-1', '/work/example', 'feat/demo', '2026-12-17T10:00:00Z', 'assistant', [{ type: 'tool_use', id: 'zzz-first', name: 'Bash', input: { command: 'pytest -q' } }]),
    claudeLine('seq-1', '/work/example', 'feat/demo', '2026-12-17T10:00:00Z', 'user', [{ type: 'tool_result', tool_use_id: 'zzz-first', is_error: true, content: '1 failed' }]),
    claudeLine('seq-1', '/work/example', 'feat/demo', '2026-12-17T10:00:00Z', 'assistant', [{ type: 'tool_use', id: 'aaa-second', name: 'Bash', input: { command: 'pytest -q' } }]),
    claudeLine('seq-1', '/work/example', 'feat/demo', '2026-12-17T10:00:00Z', 'user', [{ type: 'tool_result', tool_use_id: 'aaa-second', is_error: false, content: '1 passed' }]),
  ].join('\n');
  const seqParsed = engine.parseBatch([{ name: 'seq-tie.jsonl', size: Buffer.byteLength(seqTieLog), text: seqTieLog }], 'en');
  assert.equal(engine.isProvablyAfter(seqParsed.events[1], seqParsed.events[0]), true);
  const seqRep = engine.analyze(seqParsed.events);
  assert.equal(seqRep.groups[0].classification, 'recovered_after_error');
  assert.equal(seqRep.groups[0].hasAmbiguousOrder, false);
}

// 29. P1.1: ext-1 + ext-2 -> 2 unique / 2 scopes, ext-1 + ext-1 -> 1 unique
{
  const ext1 = [
    claudeLine('04-mcp-only', '/work/example', 'feat/demo', '2026-12-17T10:00:00Z', 'assistant', [{ type: 'tool_use', id: 'tool0', name: 'mcp__pilot__run', input: { command: ['dotnet', 'test', '--project', 'Example.Tests'], cwd: 'src' } }]),
    claudeLine('04-mcp-only', '/work/example', 'feat/demo', '2026-12-17T10:00:01Z', 'user', [{ type: 'tool_result', tool_use_id: 'tool0', is_error: false, content: 'job j0 queued' }]),
  ].join('\n');
  const ext2 = [
    claudeLine('04-mcp-only', '/work/other', 'feat/demo', '2026-12-17T10:00:00Z', 'assistant', [{ type: 'tool_use', id: 'tool0', name: 'mcp__pilot__run', input: { command: ['dotnet', 'test', '--project', 'Example.Tests'], cwd: 'src' } }]),
    claudeLine('04-mcp-only', '/work/other', 'feat/demo', '2026-12-17T10:00:01Z', 'user', [{ type: 'tool_result', tool_use_id: 'tool0', is_error: false, content: 'job j0 queued' }]),
  ].join('\n');
  const pDiff = engine.parseBatch([
    { name: 'ext-1.jsonl', size: Buffer.byteLength(ext1), text: ext1 },
    { name: 'ext-2.jsonl', size: Buffer.byteLength(ext2), text: ext2 },
  ], 'en');
  const uDiff = engine.deduplicateExternalCandidates(pDiff.externalCandidates);
  assert.equal(uDiff.length, 2);
  assert.equal(new Set(uDiff.map((c) => c.scopeHash)).size, 2);

  const pSame = engine.parseBatch([
    { name: 'ext-1a.jsonl', size: Buffer.byteLength(ext1), text: ext1 },
    { name: 'ext-1b.jsonl', size: Buffer.byteLength(ext1), text: ext1 },
  ], 'en');
  assert.equal(engine.deduplicateExternalCandidates(pSame.externalCandidates).length, 1);
}

// 30. P1.2: sha-1 + sha-2 -> no older/newer wording in EN/RU findings or handoffs, refs [2, 1]
{
  const sha1 = [
    JSON.stringify({ type: 'session_meta', payload: { id: 'sha-1', cwd: '/work/project', git: { branch: 'main', commit_hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } } }),
    JSON.stringify({ timestamp: '2026-12-15T08:01:00Z', type: 'response_item', payload: { type: 'function_call', call_id: 'callsha-1', name: 'exec_command', arguments: '{"cmd":"pytest -q"}' } }),
    JSON.stringify({ timestamp: '2026-12-15T08:01:01Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'callsha-1', output: 'Process exited with code 0\nOutput:\nOK' } }),
  ].join('\n');
  const sha2 = [
    JSON.stringify({ type: 'session_meta', payload: { id: 'sha-2', cwd: '/work/project', git: { branch: 'main', commit_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' } } }),
    JSON.stringify({ timestamp: '2026-12-15T08:03:00Z', type: 'response_item', payload: { type: 'function_call', call_id: 'callsha-2', name: 'exec_command', arguments: '{"cmd":"pwd"}' } }),
    JSON.stringify({ timestamp: '2026-12-15T08:03:01Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'callsha-2', output: 'Process exited with code 0\nOutput:\nOK' } }),
  ].join('\n');
  const shaParsed = engine.parseBatch([
    { name: 'sha-1.jsonl', size: Buffer.byteLength(sha1), text: sha1 },
    { name: 'sha-2.jsonl', size: Buffer.byteLength(sha2), text: sha2 },
  ], 'en');
  const shaRep = engine.analyze(shaParsed.events);
  const shaEval = engine.evaluateReviewFindings(shaRep);
  const shaFinding = shaEval.findings.find((f) => f.reasonCode === 'different_commit_recorded');
  assert.ok(shaFinding);
  assert.deepEqual(shaFinding.evidenceRefs.map((r) => r.groupNumber), [2, 1]);
  const fEn = JSON.stringify(engine.renderFindingText(shaFinding, 'en'));
  const fRu = JSON.stringify(engine.renderFindingText(shaFinding, 'ru'));
  assert.ok(!/\b(older|newer)\b/i.test(fEn));
  assert.ok(!/(более стар|более нов|устаревш)/i.test(fRu));
  const shaGroup = shaRep.groups.find((g) => g.freshness === 'different_commit');
  const hEn = engine.buildCaseHandoff(shaGroup, 'brief', { locale: 'en' }).text;
  const hRu = engine.buildCaseHandoff(shaGroup, 'brief', { locale: 'ru' }).text;
  assert.ok(!/\b(older|newer)\b/i.test(hEn));
  assert.ok(!/(более стар|более нов|устаревш)/i.test(hRu));
}

// 31. P1.3: mixedreceipt -> separate external_dispatch_error (observed) + external_job_queued_no_result (insufficient_data)
{
  const mixedLog = [
    claudeLine('04-mcp-only', '/work/example', 'feat/demo', '2026-12-17T10:00:00Z', 'assistant', [{ type: 'tool_use', id: 'tool0', name: 'mcp__pilot__run', input: { command: ['dotnet', 'test', '--project', 'Example.Tests'], cwd: 'src' } }]),
    claudeLine('04-mcp-only', '/work/example', 'feat/demo', '2026-12-17T10:00:01Z', 'user', [{ type: 'tool_result', tool_use_id: 'tool0', is_error: false, content: 'job j0 queued' }]),
    claudeLine('04-mcp-only', '/work/example', 'feat/demo', '2026-12-17T10:01:00Z', 'assistant', [{ type: 'tool_use', id: 'tool1', name: 'mcp__pilot__run', input: { command: ['dotnet', 'test', '--project', 'Example.Tests'], cwd: 'src' } }]),
    claudeLine('04-mcp-only', '/work/example', 'feat/demo', '2026-12-17T10:01:01Z', 'user', [{ type: 'tool_result', tool_use_id: 'tool1', is_error: true, content: 'dispatch rejected' }]),
  ].join('\n');
  const mixedParsed = engine.parseBatch([{ name: 'mixedreceipt.jsonl', size: Buffer.byteLength(mixedLog), text: mixedLog }], 'en');
  const mixedEval = engine.evaluateReviewFindings(engine.analyze(mixedParsed.events), { externalCandidates: mixedParsed.externalCandidates });
  const extErr = mixedEval.findings.find((f) => f.reasonCode === 'external_dispatch_error');
  const extQueued = mixedEval.findings.find((f) => f.reasonCode === 'external_job_queued_no_result');
  assert.ok(extErr && extErr.status === 'observed');
  assert.ok(extQueued && extQueued.status === 'insufficient_data');
  assert.equal(mixedEval.externalDispatchErrorCount, 1);
  assert.equal(mixedEval.externalCandidateCount, 2);
}

// --- LoopNotch 0.5.0 r3 evidence integrity checks ---
// 32. Issue 1: recovery evidence refs (two-passes, multiple, two-fail, no-meta, intermediate unknown-branch PASS)
{
  const mkBash = (sid, cid, branch, isError, content, ts) => [
    claudeLine(sid, '/work/example', branch, ts, 'assistant', [{ type: 'tool_use', id: cid, name: 'Bash', input: { command: 'dotnet test --project Example.Tests' } }]),
    claudeLine(sid, '/work/example', branch, ts, 'user', [{ type: 'tool_result', tool_use_id: cid, ...(isError === undefined ? {} : { is_error: isError }), content }]),
  ].join('\n');

  const twoPasses = [
    mkBash('s0', 't0', 'feat/a', true, '1 failed', '2026-12-17T10:00:00Z'),
    mkBash('s1', 't1', 'feat/a', false, '1 passed', '2026-12-17T10:01:00Z'),
    mkBash('s2', 't2', 'feat/b', false, '1 passed', '2026-12-17T10:02:00Z'),
  ].join('\n');
  const tpRep = engine.analyze(engine.parseLogContent(twoPasses, 1, 'two-passes.jsonl').events);
  assert.equal(tpRep.groups[0].runs.length, 3);
  assert.equal(tpRep.groups[0].last.callRef, 'Строка 5');
  assert.equal(tpRep.groups[0].last.gitBranch, 'feat/b');
  const tpR01 = engine.evaluateReviewFindings(tpRep).findings.find((f) => f.ruleId === 'LN-R01-branch-verification');
  assert.equal(tpR01.reasonCode, 'same_branch_recovery_observed');
  assert.deepEqual(tpR01.evidenceRefs.map((r) => [r.runIndex, r.callRef, r.role]), [
    [0, 'Строка 1', 'failure'],
    [1, 'Строка 3', 'pass'],
  ]);

  const multiple = [
    mkBash('s0', 't0', 'feat/a', true, '1 failed', '2026-12-17T10:00:00Z'),
    mkBash('s1', 't1', 'feat/b', false, '1 passed', '2026-12-17T10:01:00Z'),
    mkBash('s2', 't2', 'feat/a', false, '1 passed', '2026-12-17T10:02:00Z'),
  ].join('\n');
  const mR01 = engine.evaluateReviewFindings(engine.analyze(engine.parseLogContent(multiple, 1, 'multiple.jsonl').events))
    .findings.find((f) => f.ruleId === 'LN-R01-branch-verification');
  assert.deepEqual(mR01.evidenceRefs.map((r) => [r.callRef, r.role]), [
    ['Строка 1', 'failure'],
    ['Строка 5', 'pass'],
  ]);

  const twoFail = [
    mkBash('s0', 't0', 'feat/a', true, '1 failed', '2026-12-17T10:00:00Z'),
    mkBash('s1', 't1', 'feat/b', true, '1 failed', '2026-12-17T10:01:00Z'),
    mkBash('s2', 't2', 'feat/a', false, '1 passed', '2026-12-17T10:02:00Z'),
  ].join('\n');
  const tfR01 = engine.evaluateReviewFindings(engine.analyze(engine.parseLogContent(twoFail, 1, 'two-fail.jsonl').events))
    .findings.find((f) => f.ruleId === 'LN-R01-branch-verification');
  assert.equal(tfR01.reasonCode, 'pass_on_different_branch');
  assert.deepEqual(tfR01.evidenceRefs.map((r) => [r.callRef, r.role]), [
    ['Строка 3', 'failure'],
    ['Строка 5', 'pass'],
  ]);

  const noMeta = [
    mkBash('s0', 't0', null, true, '1 failed', '2026-12-17T10:00:00Z'),
    mkBash('s1', 't1', null, false, '1 passed', '2026-12-17T10:01:00Z'),
  ].join('\n');
  const nmR01 = engine.evaluateReviewFindings(engine.analyze(engine.parseLogContent(noMeta, 1, 'no-meta.jsonl').events))
    .findings.find((f) => f.ruleId === 'LN-R01-branch-verification');
  assert.equal(nmR01.status, 'insufficient_data');
  assert.equal(nmR01.isOpen, false);
  assert.equal(nmR01.reasonCode, 'both_branches_unknown');
  assert.deepEqual(nmR01.evidenceRefs.map((r) => [r.callRef, r.role]), [
    ['Строка 1', 'failure'],
    ['Строка 3', 'pass'],
  ]);

  const interUnknown = [
    mkBash('s0', 't0', 'feat/a', true, '1 failed', '2026-12-17T10:00:00Z'),
    mkBash('s1', 't1', null, false, '1 passed', '2026-12-17T10:01:00Z'),
    mkBash('s2', 't2', 'feat/b', false, '1 passed', '2026-12-17T10:02:00Z'),
  ].join('\n');
  const iuRep = engine.analyze(engine.parseLogContent(interUnknown, 1, 'inter.jsonl').events);
  assert.equal(iuRep.groups[0].last.callRef, 'Строка 5');
  const iuR01 = engine.evaluateReviewFindings(iuRep).findings.find((f) => f.ruleId === 'LN-R01-branch-verification');
  assert.equal(iuR01.reasonCode, 'pass_branch_unknown');
  assert.deepEqual(iuR01.evidenceRefs.map((r) => [r.callRef, r.role]), [
    ['Строка 1', 'failure'],
    ['Строка 3', 'pass'],
  ]);
}

// 33. Issue 2: 5 exit-code control cases in CJS engine
{
  // Explicit numeric exit code 0 (Codex)
  const codexZero = [
    JSON.stringify({ type: 'session_meta', payload: { id: 'cx-0', cwd: '/work/example' } }),
    JSON.stringify({ timestamp: '2026-12-17T10:00:00Z', type: 'response_item', payload: { type: 'function_call', call_id: 'c0', name: 'exec_command', arguments: '{"cmd":"pytest -q"}' } }),
    JSON.stringify({ timestamp: '2026-12-17T10:00:01Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'c0', output: JSON.stringify({ output: 'ok', metadata: { exit_code: 0 } }) } }),
  ].join('\n');
  const czEv = engine.parseLogContent(codexZero, 1, 'cx0.jsonl').events;
  assert.equal(czEv[0].statusReason, 'exit_zero');
  const czR04 = engine.evaluateReviewFindings(engine.analyze(czEv)).findings.find((f) => f.ruleId === 'LN-R04-unconfirmed-outcome');
  assert.equal(czR04.reasonCode, 'latest_run_passed_exit_zero');
  assert.ok(engine.renderFindingText(czR04, 'en').whatIsVisible.includes('exit code 0'));
  assert.ok(engine.renderFindingText(czR04, 'ru').whatIsVisible.includes('с кодом 0'));

  // Non-zero exit code (Codex)
  const codexFail = [
    JSON.stringify({ type: 'session_meta', payload: { id: 'cx-1', cwd: '/work/example' } }),
    JSON.stringify({ timestamp: '2026-12-17T10:00:00Z', type: 'response_item', payload: { type: 'function_call', call_id: 'c1', name: 'exec_command', arguments: '{"cmd":"pytest -q"}' } }),
    JSON.stringify({ timestamp: '2026-12-17T10:00:01Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: JSON.stringify({ output: '1 failed', metadata: { exit_code: 1 } }) } }),
  ].join('\n');
  const cfEv = engine.parseLogContent(codexFail, 1, 'cx1.jsonl').events;
  assert.equal(cfEv[0].status, 'error');
  assert.equal(cfEv[0].statusReason, 'exit_nonzero');
  const cfR04 = engine.evaluateReviewFindings(engine.analyze(cfEv)).findings.find((f) => f.ruleId === 'LN-R04-unconfirmed-outcome');
  assert.equal(cfR04.isOpen, true);
  assert.equal(cfR04.status, 'observed');

  // Claude is_error: false -> tool_ok + neutral EN/RU wording
  const clOk = [
    claudeLine('cl-ok', '/work/example', null, '2026-12-17T10:00:00Z', 'assistant', [{ type: 'tool_use', id: 't0', name: 'Bash', input: { command: 'pytest -q' } }]),
    claudeLine('cl-ok', '/work/example', null, '2026-12-17T10:00:01Z', 'user', [{ type: 'tool_result', tool_use_id: 't0', is_error: false, content: '1 passed' }]),
  ].join('\n');
  const clOkEv = engine.parseLogContent(clOk, 1, 'cl-ok.jsonl').events;
  assert.equal(clOkEv[0].status, 'ok');
  assert.equal(clOkEv[0].statusReason, 'tool_ok');
  const clOkFindings = engine.evaluateReviewFindings(engine.analyze(clOkEv)).findings;
  const clOkR04 = clOkFindings.find((f) => f.ruleId === 'LN-R04-unconfirmed-outcome');
  const clOkR02 = clOkFindings.find((f) => f.ruleId === 'LN-R02-commit-applicability');
  assert.equal(clOkR04.reasonCode, 'latest_run_passed');
  for (const f of [clOkR04, clOkR02]) {
    assert.ok(!/\b(?:exit\s*(?:code\s*)?0|exited\s*(?:with\s*(?:code\s*)?)?0)\b/i.test(JSON.stringify(engine.renderFindingText(f, 'en'))));
    assert.ok(!/код(?:ом)?(?:\s+завершения)?\s*0\b/i.test(JSON.stringify(engine.renderFindingText(f, 'ru'))));
  }

  // Missing status
  const clMiss = [
    claudeLine('cl-m', '/work/example', 'feat/a', '2026-12-17T10:00:00Z', 'assistant', [{ type: 'tool_use', id: 't0', name: 'Bash', input: { command: 'pytest -q' } }]),
    claudeLine('cl-m', '/work/example', 'feat/a', '2026-12-17T10:00:01Z', 'user', [{ type: 'tool_result', tool_use_id: 't0', content: 'output' }]),
  ].join('\n');
  const clMissEv = engine.parseLogContent(clMiss, 1, 'cl-m.jsonl').events;
  assert.equal(clMissEv[0].status, 'unknown');
  assert.equal(clMissEv[0].statusReason, 'missing_status');
  const clMissR04 = engine.evaluateReviewFindings(engine.analyze(clMissEv)).findings.find((f) => f.ruleId === 'LN-R04-unconfirmed-outcome');
  assert.equal(clMissR04.isOpen, true);
  assert.equal(clMissR04.reasonCode, 'missing_exit_status');

  // External queued receipt
  const extQueued = [
    claudeLine('ext-s', '/work/example', 'feat/a', '2026-12-17T10:00:00Z', 'assistant', [{ type: 'tool_use', id: 't0', name: 'mcp__pilot__run', input: { command: ['pytest', '-q'] } }]),
    claudeLine('ext-s', '/work/example', 'feat/a', '2026-12-17T10:00:01Z', 'user', [{ type: 'tool_result', tool_use_id: 't0', is_error: false, content: 'job j1 queued' }]),
  ].join('\n');
  const extParsed = engine.parseLogContent(extQueued, 1, 'ext.jsonl');
  assert.equal(extParsed.events.length, 0);
  assert.equal(extParsed.externalCandidates.length, 1);
  assert.equal(extParsed.externalCandidates[0].outcome, 'queued');
  const extEval = engine.evaluateReviewFindings(engine.analyze([]), { externalCandidates: extParsed.externalCandidates });
  assert.equal(extEval.externalFindings.length, 1);
  assert.equal(extEval.externalFindings[0].ruleId, 'LN-R05-external-unconfirmed');
  assert.equal(extEval.externalFindings[0].isOpen, true);
}

// 34. LoopNotch 0.5.0 final: mid-unknown intermediate passing run wording across presets and locales
{
  const midUnknownRaw = [
    claudeLine('s0', '/work/example', 'feat/a', '2026-12-17T10:00:00Z', 'assistant', [{ type: 'tool_use', id: 't0', name: 'Bash', input: { command: 'dotnet test --project Example.Tests' } }]),
    claudeLine('s0', '/work/example', 'feat/a', '2026-12-17T10:00:00Z', 'user', [{ type: 'tool_result', tool_use_id: 't0', is_error: true, content: '1 failed' }]),
    claudeLine('s1', '/work/example', undefined, '2026-12-17T10:01:00Z', 'assistant', [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'dotnet test --project Example.Tests' } }]),
    claudeLine('s1', '/work/example', undefined, '2026-12-17T10:01:00Z', 'user', [{ type: 'tool_result', tool_use_id: 't1', is_error: false, content: '1 passed' }]),
    claudeLine('s2', '/work/example', 'feat/b', '2026-12-17T10:02:00Z', 'assistant', [{ type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'dotnet test --project Example.Tests' } }]),
    claudeLine('s2', '/work/example', 'feat/b', '2026-12-17T10:02:00Z', 'user', [{ type: 'tool_result', tool_use_id: 't2', is_error: false, content: '1 passed' }]),
  ].join('\n');
  const midRep = engine.analyze(engine.parseLogContent(midUnknownRaw, 1, 'mid-unknown.jsonl').events);
  assert.equal(midRep.groups.length, 1);
  const midGroup = midRep.groups[0];
  assert.equal(midGroup.last.callRef, 'Строка 5');
  assert.deepEqual(midGroup.runs.map((r) => r.gitBranch || null), ['feat/a', null, 'feat/b']);
  assert.equal(midGroup.recoveryBranchComparison, 'unknown');
  assert.equal(midGroup.recoveryBranchMissingSide, 'pass');
  assert.equal(engine.isOpenVerificationGroup(midGroup), true);
  const midR01 = engine.evaluateReviewFindings(midRep).findings.find((f) => f.ruleId === 'LN-R01-branch-verification');
  assert.equal(midR01.reasonCode, 'pass_branch_unknown');
  assert.deepEqual(midR01.evidenceRefs.map((r) => [r.callRef, r.role]), [
    ['Строка 1', 'failure'],
    ['Строка 3', 'pass'],
  ]);
  const midSel = engine.getDefaultSelection(midRep);
  for (const preset of ['brief', 'checklist', 'continuation_prompt']) {
    for (const locale of ['ru', 'en']) {
      const caseText = engine.buildCaseHandoff(midGroup, preset, { locale }).text;
      const repText = engine.buildReportHandoff(midRep, midSel, preset, { locale }).text;
      for (const text of [caseText, repText]) {
        assert.ok(!text.includes('feat/a'), `leaked feat/a in ${preset}/${locale}`);
        assert.ok(!text.includes('feat/b'), `leaked feat/b in ${preset}/${locale}`);
        if (locale === 'ru') {
          assert.ok(text.toLowerCase().includes('у одного из последующих успешных запусков ветка не записана'), `missing RU phrase in ${preset}`);
          assert.ok(text.toLowerCase().includes('успех на исходной ветке пока не подтверждён'), `missing RU unconfirmed phrase in ${preset}`);
          assert.ok(!/последний запуск(?:\s+в\s+[^.,;]+)?\s+прошёл успешно,\s*(?:но|однако)\s+ветк/i.test(text), `blamed latest run in RU ${preset}`);
        } else {
          assert.ok(/subsequent passing run/i.test(text), `missing EN phrase in ${preset}`);
          assert.ok(/not yet confirmed/i.test(text), `missing EN unconfirmed phrase in ${preset}`);
          assert.ok(!/latest run(?:\s+in\s+[^.,;]+)?\s+passed,\s*but\s+(?:its|the)\s+(?:git\s+)?branch/i.test(text), `blamed latest run in EN ${preset}`);
        }
      }
    }
  }
}

// --- LoopNotch 0.6.0 compound-check hint regression checks ---
// 35. All 13 controls.cjs commands: strict isVerificationCommand vs detectCompoundCheckHint
{
  const controlsCmds = [
    'npm test',
    'pytest -q',
    'cargo test',
    'go test ./...',
    'npx vitest run',
    'npm run build',
    'npm run typecheck',
    'pnpm lint',
    'npm run lint',
    'dotnet test',
    'tsc --noEmit',
    'python -m pytest',
    './gradlew test',
  ];
  for (const cmd of controlsCmds) {
    assert.equal(engine.isVerificationCommand(cmd), true, `strict standalone: ${cmd}`);
    assert.equal(engine.detectCompoundCheckHint(cmd), null, `hint standalone: ${cmd}`);
    assert.equal(engine.isVerificationCommand(`cd src && ${cmd}`), false, `strict cd &&: ${cmd}`);
    assert.deepEqual(engine.detectCompoundCheckHint(`cd src && ${cmd}`), { kind: 'cd_and_check' }, `hint cd &&: ${cmd}`);
    assert.equal(engine.isCompoundCheckHint(`cd src && ${cmd}`), true, `isCompoundCheckHint cd &&: ${cmd}`);
    assert.equal(engine.isVerificationCommand(`${cmd} | tail -n 10`), false, `strict pipe: ${cmd}`);
    assert.equal(engine.detectCompoundCheckHint(`${cmd} | tail -n 10`), null, `hint pipe: ${cmd}`);
    assert.equal(engine.isVerificationCommand(`${cmd} && echo done`), false, `strict chain: ${cmd}`);
    assert.equal(engine.detectCompoundCheckHint(`${cmd} && echo done`), null, `hint chain: ${cmd}`);
  }
  for (const neg of ['git status', 'false', 'true']) {
    assert.equal(engine.isVerificationCommand(neg), false, `strict neg: ${neg}`);
    assert.equal(engine.detectCompoundCheckHint(neg), null, `hint neg: ${neg}`);
    assert.equal(engine.isVerificationCommand(`cd src && ${neg}`), false, `strict cd neg: ${neg}`);
    assert.equal(engine.detectCompoundCheckHint(`cd src && ${neg}`), null, `hint cd neg: ${neg}`);
  }
}

// 36. Negative narrow grammar cases
{
  const negatives = [
    'cd - && npm test',
    'cd -P src && npm test',
    'cd -- src && npm test',
    'cd /abs && npm test',
    'cd ~/src && npm test',
    'cd .. && npm test',
    'cd . && npm test',
    'cd a/../b && npm test',
    'cd src//sub && npm test',
    'cd $DIR && npm test',
    'cd $(pwd) && npm test',
    'cd `pwd` && npm test',
    'cd "src" && npm test',
    "cd 'src' && npm test",
    'cd src\\ sub && npm test',
    'cd src && npm test\necho done',
    'cd src && npm test # comment',
    '(cd src && npm test)',
    'cd src && npm test | tail -n 10',
    'cd src && npm test > out.log',
    'cd src && npm test && echo ok',
    'cd a && cd b && npm test',
    'cd src && npm test; echo ok',
    'cd src || npm test',
    'cd src & npm test',
    "printf '%s\\n' 'cd src && npm test'",
    'git status',
    'cd src && git status',
    'cd src && echo npm test',
    'cd src && npm test --help',
  ];
  for (const neg of negatives) {
    assert.equal(engine.detectCompoundCheckHint(neg), null, `should reject: ${JSON.stringify(neg)}`);
    assert.equal(engine.isCompoundCheckHint(neg), false, `isCompoundCheckHint should reject: ${JSON.stringify(neg)}`);
  }
}

// 37. All 4 statuses on cd src && npm test (ok, error, unknown, canceled)
{
  const base = 1767000000000;
  const rep = engine.analyze([
    { agent: 'Codex', sessionId: 's-4', callId: 'c1', cwd: '/demo/p4', cmd: 'cd src && npm test', startedAt: base, completedAt: base + 1000, t: base, status: 'ok', statusReason: 'exit_zero', ok: true, output: 'ok', outputTruncated: false, model: null, fileSlot: 1, fileName: 's.jsonl', callRef: 'L1', resultRef: 'L2' },
    { agent: 'Codex', sessionId: 's-4', callId: 'c2', cwd: '/demo/p4', cmd: 'cd src && npm test', startedAt: base + 2000, completedAt: base + 3000, t: base + 2000, status: 'error', statusReason: 'exit_nonzero', ok: false, output: 'fail', outputTruncated: false, model: null, fileSlot: 1, fileName: 's.jsonl', callRef: 'L3', resultRef: 'L4' },
    { agent: 'Codex', sessionId: 's-4', callId: 'c3', cwd: '/demo/p4', cmd: 'cd src && npm test', startedAt: base + 4000, completedAt: null, t: base + 4000, status: 'unknown', statusReason: 'missing_status', ok: null, output: '', outputTruncated: false, model: null, fileSlot: 1, fileName: 's.jsonl', callRef: 'L5', resultRef: null },
    { agent: 'Codex', sessionId: 's-4', callId: 'c4', cwd: '/demo/p4', cmd: 'cd src && npm test', startedAt: base + 6000, completedAt: base + 7000, t: base + 6000, status: 'canceled', statusReason: 'canceled', ok: null, output: '', outputTruncated: false, model: null, fileSlot: 1, fileName: 's.jsonl', callRef: 'L7', resultRef: 'L8' },
  ]);
  assert.equal(rep.groups.length, 1);
  assert.equal(rep.groups[0].isVerificationCheck, false);
  assert.equal(rep.projects[0].checks.length, 0);
  assert.equal(rep.projects[0].lastVerifiedCheck, null);
  assert.equal(rep.projects[0].compoundCheckHints.length, 4);
  assert.deepEqual(rep.projects[0].compoundCheckHints.map((h) => h.status), ['canceled', 'unknown', 'error', 'ok']);

  const canceledOnly = engine.analyze([
    { agent: 'Codex', sessionId: 's-cx', callId: 'cx1', cwd: '/demo/cx', cmd: 'cd src && npm test', startedAt: base, completedAt: base + 500, t: base, status: 'canceled', statusReason: 'canceled', ok: null, output: '', outputTruncated: false, model: null, fileSlot: 1, fileName: 'cx.jsonl', callRef: 'L1', resultRef: 'L2' },
  ]);
  for (const locale of ['ru', 'en']) {
    for (const preset of ['brief', 'checklist', 'continuation_prompt']) {
      const text = engine.buildReportHandoff(canceledOnly, { selectedProjectId: 1, allowMixProjects: false, selectedGroupKeys: [] }, preset, { locale }).text;
      if (locale === 'en') {
        assert.ok(text.includes('the whole command was canceled and check execution is not confirmed'), `${preset}/en missing canceled disclaimer`);
        assert.ok(!text.includes('## Recent passing checks'), `${preset}/en leaked passing checks`);
      } else {
        assert.ok(text.includes('вся команда была отменена, запуск проверки не подтверждён'), `${preset}/ru missing canceled disclaimer`);
        assert.ok(!text.includes('## Последние успешные проверки'), `${preset}/ru leaked passing checks`);
      }
    }
  }
}

// 38. Branch-switch non-closure: direct FAIL -> silent git switch -> cd src && npm test exit 0
{
  const base = 1767001000000;
  const evs = [
    { agent: 'Codex', sessionId: 's-bs', callId: 'b1', cwd: '/demo/bs', cmd: 'npm test', startedAt: base, completedAt: base + 500, t: base, status: 'error', statusReason: 'exit_nonzero', ok: false, output: 'err', outputTruncated: false, model: null, fileSlot: 1, fileName: 'bs.jsonl', callRef: 'L1', resultRef: 'L2', gitBranch: 'feat/work', gitCommit: null, gitDirty: null, gitSource: 'session_meta' },
    { agent: 'Codex', sessionId: 's-bs', callId: 'b2', cwd: '/demo/bs', cmd: 'git switch main', startedAt: base + 1000, completedAt: base + 1200, t: base + 1000, status: 'ok', statusReason: 'exit_zero', ok: true, output: '', outputTruncated: false, model: null, fileSlot: 1, fileName: 'bs.jsonl', callRef: 'L3', resultRef: 'L4', gitBranch: 'main', gitCommit: null, gitDirty: null, gitSource: 'git_command' },
    { agent: 'Codex', sessionId: 's-bs', callId: 'b3', cwd: '/demo/bs', cmd: 'cd src && npm test', startedAt: base + 2000, completedAt: base + 2500, t: base + 2000, status: 'ok', statusReason: 'exit_zero', ok: true, output: 'ok', outputTruncated: false, model: null, fileSlot: 1, fileName: 'bs.jsonl', callRef: 'L5', resultRef: 'L6', gitBranch: null, gitCommit: null, gitDirty: null, gitSource: null },
  ];
  const r1 = engine.analyze(evs);
  const g1 = r1.groups.find((gr) => gr.cmd === 'npm test');
  assert.equal(g1.last.status, 'error');
  assert.equal(engine.isOpenVerificationGroup(g1), true);
  assert.equal(r1.projects[0].lastVerifiedCheck, null);
  assert.equal(r1.projects[0].compoundCheckHints.length, 1);

  const rDiff = engine.analyze(evs.concat([
    { agent: 'Codex', sessionId: 's-bs', callId: 'b4', cwd: '/demo/bs', cmd: 'npm test', startedAt: base + 3000, completedAt: base + 3500, t: base + 3000, status: 'ok', statusReason: 'exit_zero', ok: true, output: 'ok', outputTruncated: false, model: null, fileSlot: 1, fileName: 'bs.jsonl', callRef: 'L7', resultRef: 'L8', gitBranch: 'main', gitCommit: null, gitDirty: null, gitSource: 'git_command' },
  ]));
  const gDiff = rDiff.groups.find((gr) => gr.cmd === 'npm test');
  assert.equal(gDiff.classification, 'cross_branch_unconfirmed');
  assert.equal(engine.isOpenVerificationGroup(gDiff), true);

  const rSame = engine.analyze(evs.concat([
    { agent: 'Codex', sessionId: 's-bs', callId: 'b4', cwd: '/demo/bs', cmd: 'npm test', startedAt: base + 3000, completedAt: base + 3500, t: base + 3000, status: 'ok', statusReason: 'exit_zero', ok: true, output: 'ok', outputTruncated: false, model: null, fileSlot: 1, fileName: 'bs.jsonl', callRef: 'L7', resultRef: 'L8', gitBranch: 'feat/work', gitCommit: null, gitDirty: null, gitSource: 'session_meta' },
  ]));
  const gSame = rSame.groups.find((gr) => gr.cmd === 'npm test');
  assert.equal(gSame.classification, 'recovered_after_error');
  assert.equal(engine.isOpenVerificationGroup(gSame), false);
}

// 39. Multi-dir isolation & duplicate file deduplication
{
  const mkCxFile = (id, cwd, ts) => [
    JSON.stringify({ type: 'session_meta', payload: { id, cwd } }),
    JSON.stringify({ timestamp: ts, type: 'response_item', payload: { type: 'function_call', name: 'exec_command', call_id: `${id}-c1`, arguments: '{"cmd":"cd src && npm test"}' } }),
    JSON.stringify({ timestamp: ts, type: 'response_item', payload: { type: 'function_call_output', call_id: `${id}-c1`, output: 'Process exited with code 0\nOutput:\nok' } }),
  ].join('\n');
  const fA = mkCxFile('md-a', '/demo/dir-a', '2026-12-15T08:01:00Z');
  const fB = mkCxFile('md-b', '/demo/dir-b', '2026-12-15T08:02:00Z');
  const batch = engine.parseBatch([
    { name: 'a.jsonl', size: Buffer.byteLength(fA), text: fA },
    { name: 'a-copy.jsonl', size: Buffer.byteLength(fA), text: fA },
    { name: 'b.jsonl', size: Buffer.byteLength(fB), text: fB },
  ], 'en');
  const rep = engine.analyze(batch.events);
  assert.equal(rep.projects.length, 2);
  assert.equal(rep.projects[0].compoundCheckHints.length, 1);
  assert.equal(rep.projects[1].compoundCheckHints.length, 1);
}

// 40. All 4 agent formats (Codex, Claude Code, OpenCode, Antigravity) with and without confirmed cwd
{
  const cases = [
    [
      'Codex',
      [
        JSON.stringify({ type: 'session_meta', payload: { id: 'f-cx1', cwd: '/demo/app' } }),
        JSON.stringify({ timestamp: '2026-12-15T08:01:00Z', type: 'response_item', payload: { type: 'function_call', name: 'exec_command', call_id: 'c1', arguments: '{"cmd":"cd src && npm test"}' } }),
        JSON.stringify({ timestamp: '2026-12-15T08:02:00Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: 'Process exited with code 0\nOutput:\nok' } }),
      ].join('\n'),
      [
        JSON.stringify({ type: 'session_meta', payload: { id: 'f-cx2' } }),
        JSON.stringify({ timestamp: '2026-12-15T08:01:00Z', type: 'response_item', payload: { type: 'function_call', name: 'exec_command', call_id: 'c2', arguments: '{"cmd":"cd src && npm test"}' } }),
        JSON.stringify({ timestamp: '2026-12-15T08:02:00Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'c2', output: 'Process exited with code 0\nOutput:\nok' } }),
      ].join('\n'),
    ],
    [
      'Claude Code',
      [
        claudeLine('f-cl1', '/demo/app', null, '2026-12-15T08:01:00Z', 'assistant', [{ type: 'tool_use', id: 'u1', name: 'Bash', input: { command: 'cd packages/api && pytest -q' } }]),
        claudeLine('f-cl1', undefined, null, '2026-12-15T08:02:00Z', 'user', [{ type: 'tool_result', tool_use_id: 'u1', is_error: false, content: '3 passed' }]),
      ].join('\n'),
      [
        claudeLine('f-cl2', undefined, null, '2026-12-15T08:01:00Z', 'assistant', [{ type: 'tool_use', id: 'u2', name: 'Bash', input: { command: 'cd packages/api && pytest -q' } }]),
        claudeLine('f-cl2', undefined, null, '2026-12-15T08:02:00Z', 'user', [{ type: 'tool_result', tool_use_id: 'u2', is_error: false, content: '3 passed' }]),
      ].join('\n'),
    ],
    [
      'OpenCode',
      JSON.stringify({ info: { id: 'f-oc1', directory: '/demo/app' }, messages: [{ info: { role: 'assistant' }, parts: [{ type: 'tool', tool: 'bash', callID: 'o1', state: { status: 'completed', metadata: { exit: 0 }, output: 'ok', input: { command: 'cd crates/core && cargo test' }, time: { start: '2026-12-15T08:01:00Z' } } }] }] }),
      JSON.stringify({ info: { id: 'f-oc2' }, messages: [{ info: { role: 'assistant' }, parts: [{ type: 'tool', tool: 'bash', callID: 'o2', state: { status: 'completed', metadata: { exit: 0 }, output: 'ok', input: { command: 'cd crates/core && cargo test' }, time: { start: '2026-12-15T08:01:00Z' } } }] }] }),
    ],
    [
      'Antigravity',
      [
        JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-12-15T08:01:00Z', tool_calls: [{ name: 'run_command', args: { CommandLine: 'cd services/web && go test ./...', Cwd: '/demo/app' } }] }),
        JSON.stringify({ step_index: 2, type: 'GENERIC', status: 'DONE', created_at: '2026-12-15T08:02:00Z', content: 'Command exited with code 0.\n\nCommand output:\nok' }),
      ].join('\n'),
      [
        JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-12-15T08:01:00Z', tool_calls: [{ name: 'run_command', args: { CommandLine: 'cd services/web && go test ./...' } }] }),
        JSON.stringify({ step_index: 2, type: 'GENERIC', status: 'DONE', created_at: '2026-12-15T08:02:00Z', content: 'Command exited with code 0.\n\nCommand output:\nok' }),
      ].join('\n'),
    ],
  ];
  for (const [label, withCwd, noCwd] of cases) {
    for (const [variant, raw, expScope] of [['with cwd', withCwd, 'cwd'], ['no cwd', noCwd, 'session']]) {
      const parsed = engine.parseLogContent(raw, 1);
      assert.equal(parsed.events.length, 1, `${label} ${variant}`);
      const rep = engine.analyze(parsed.events);
      assert.equal(rep.projects[0].scopeKind, expScope, `${label} ${variant} scopeKind`);
      assert.equal(rep.projects[0].checks.length, 0, `${label} ${variant} checks`);
      assert.equal(rep.projects[0].lastVerifiedCheck, null, `${label} ${variant} lastVerifiedCheck`);
      assert.equal(rep.projects[0].compoundCheckHints.length, 1, `${label} ${variant} hints`);
      assert.equal(rep.projects[0].compoundCheckHints[0].kind, 'cd_and_check', `${label} ${variant} kind`);
    }
  }
}

// 41. Canary privacy checks across CompoundCheckHint, safe summary, case & report handoffs (3 presets x RU/EN)
{
  const canaries = [
    'CANARY_CWD_101',
    'CANARY_SUBDIR_202',
    'CANARY_CMD_ARG_303',
    'CANARY_OUTPUT_404',
    'CANARY_SESSION_505',
    'CANARY_FILE_606',
  ];
  const base = 1767002000000;
  const rep = engine.analyze([
    { agent: 'Codex', sessionId: canaries[4], callId: 'cn1', cwd: `/demo/${canaries[0]}`, cmd: `cd ${canaries[1]} && pytest -q --tag=${canaries[2]}`, startedAt: base, completedAt: base + 1000, t: base, status: 'ok', statusReason: 'exit_zero', ok: true, output: `stderr ${canaries[3]}`, outputTruncated: false, model: null, fileSlot: 1, fileName: `${canaries[5]}.jsonl`, callRef: 'L1', resultRef: 'L2' },
    { agent: 'Codex', sessionId: canaries[4], callId: 'cn2', cwd: `/demo/${canaries[0]}`, cmd: `cd ${canaries[1]} && pytest -q --tag=${canaries[2]}`, startedAt: base + 2000, completedAt: base + 3000, t: base + 2000, status: 'canceled', statusReason: 'canceled', ok: null, output: `stderr ${canaries[3]}`, outputTruncated: false, model: null, fileSlot: 1, fileName: `${canaries[5]}.jsonl`, callRef: 'L3', resultRef: 'L4' },
  ]);
  const hints = rep.projects[0].compoundCheckHints;
  const hintsJson = JSON.stringify(hints);
  for (const c of canaries) assert.ok(!hintsJson.includes(c), `hint leaked ${c}`);

  const gr = rep.groups[0];
  const summaryJson = JSON.stringify(engine.toSafeCompoundCheckHintSummary(hints, {}, new Map([[gr.number, gr.key]]), 'en'));
  for (const c of canaries) assert.ok(!summaryJson.includes(c), `safe summary leaked ${c}`);

  for (const locale of ['ru', 'en']) {
    for (const preset of ['brief', 'checklist', 'continuation_prompt']) {
      const caseOut = engine.buildCaseHandoff(gr, preset, { locale });
      const repOut = engine.buildReportHandoff(rep, { selectedProjectId: 1, allowMixProjects: false, selectedGroupKeys: [] }, preset, { locale });
      for (const c of canaries) {
        assert.ok(!caseOut.text.includes(c), `case ${preset}/${locale} text leaked ${c}`);
        assert.ok(!JSON.stringify(caseOut.bundle.compoundCheckHints).includes(c), `case ${preset}/${locale} hints leaked ${c}`);
        assert.ok(!JSON.stringify(caseOut.bundle.checks).includes(c), `case ${preset}/${locale} checks leaked ${c}`);
        assert.ok(!JSON.stringify(caseOut.bundle.verifiedChecks).includes(c), `case ${preset}/${locale} verifiedChecks leaked ${c}`);
        assert.ok(!repOut.text.includes(c), `report ${preset}/${locale} text leaked ${c}`);
        assert.ok(!JSON.stringify(repOut.bundle.compoundCheckHints).includes(c), `report ${preset}/${locale} hints leaked ${c}`);
        assert.ok(!JSON.stringify(repOut.bundle.checks).includes(c), `report ${preset}/${locale} checks leaked ${c}`);
        assert.ok(!JSON.stringify(repOut.bundle.verifiedChecks).includes(c), `report ${preset}/${locale} verifiedChecks leaked ${c}`);
      }
    }
  }
}

// --- LoopNotch 0.6.0 Claude Code Bash cwd mismatch regression checks ---
// 42. control.jsonl vs mismatch.jsonl parity via engine.parseBatch / analyze / findings
{
  const controlText = [
    JSON.stringify({ sessionId: 'demo', type: 'assistant', cwd: '/project', timestamp: '2026-01-01T01:01:01.000Z', message: { content: [{ type: 'tool_use', name: 'Bash', id: 'a', input: { command: 'npm test' } }] } }),
    JSON.stringify({ sessionId: 'demo', type: 'user', cwd: '/project', timestamp: '2026-01-01T01:01:02.000Z', message: { content: [{ type: 'tool_result', tool_use_id: 'a', is_error: false, content: 'ok' }] } }),
    JSON.stringify({ sessionId: 'demo', type: 'assistant', cwd: '/project', timestamp: '2026-01-01T01:01:03.000Z', message: { content: [{ type: 'tool_use', name: 'Bash', id: 'b', input: { command: 'npm test' } }] } }),
    JSON.stringify({ sessionId: 'demo', type: 'user', cwd: '/project', timestamp: '2026-01-01T01:01:04.000Z', message: { content: [{ type: 'tool_result', tool_use_id: 'b', is_error: true, content: 'error' }] } }),
  ].join('\n');
  const mismatchText = controlText.replace(/"cwd":"\/project","timestamp":"2026-01-01T01:01:04.000Z"/, '"cwd":"/elsewhere","timestamp":"2026-01-01T01:01:04.000Z"');

  const ctrlBatch = engine.parseBatch([{ name: 'control.jsonl', size: Buffer.byteLength(controlText), text: controlText }], 'ru');
  assert.equal(ctrlBatch.events.length, 2);
  assert.equal(ctrlBatch.diagnostics[0].status, 'ok');
  assert.equal(ctrlBatch.cwdMismatchCandidates.length, 0);
  const ctrlRep = engine.analyze(ctrlBatch.events, false, { cwdMismatchCalls: ctrlBatch.cwdMismatchCandidates });
  const ctrlEval = engine.evaluateReviewFindings(ctrlRep);
  assert.equal(ctrlEval.findings.find((fn) => fn.ruleId === 'LN-R04-unconfirmed-outcome').status, 'observed');

  const misBatch = engine.parseBatch([{ name: 'mismatch.jsonl', size: Buffer.byteLength(mismatchText), text: mismatchText }], 'ru');
  assert.equal(misBatch.events.length, 1);
  assert.equal(misBatch.diagnostics[0].status, 'partial');
  assert.equal(misBatch.diagnostics[0].skippedCalls, 1);
  assert.equal(misBatch.diagnostics[0].cwdMismatchCalls, 1);
  assert.equal(misBatch.cwdMismatchCandidates.length, 1);
  const misRep = engine.analyze(misBatch.events, false, { cwdMismatchCalls: misBatch.cwdMismatchCandidates });
  assert.equal(misRep.groups[0].unlinkedCwdMismatch.chronology, 'after_latest');
  assert.equal(misRep.unconfirmedCwdMismatchCount, 1);
  const misEval = engine.evaluateReviewFindings(misRep);
  const misR04 = misEval.findings.find((fn) => fn.ruleId === 'LN-R04-unconfirmed-outcome');
  assert.equal(misR04.status, 'insufficient_data');
  assert.equal(misR04.reasonCode, 'later_call_cwd_mismatch');
  assert.equal(engine.selectTopNextAction(misEval, misRep).kind, 'open_finding');
  assert.ok(engine.renderFindingText(misR04, 'ru').title.includes('позже запрошена та же проверка'));
  assert.ok(engine.renderFindingText(misR04, 'en').title.includes('same check requested later'));
}

// 43. All-mismatch empty report explains why report is empty in RU and EN
{
  const onlyMis = [
    JSON.stringify({ sessionId: 'demo', type: 'assistant', cwd: '/proj-a', timestamp: '2026-01-01T01:01:01.000Z', message: { content: [{ type: 'tool_use', name: 'Bash', id: 'm1', input: { command: 'echo check' } }] } }),
    JSON.stringify({ sessionId: 'demo', type: 'user', cwd: '/proj-b', timestamp: '2026-01-01T01:01:02.000Z', message: { content: [{ type: 'tool_result', tool_use_id: 'm1', is_error: true, content: 'fail' }] } }),
  ].join('\n');
  const ruRes = engine.parseLogContent(onlyMis, 1, 'only.jsonl', 0, 'ru');
  assert.equal(ruRes.events.length, 0);
  assert.equal(ruRes.diagnostic.status, 'no_commands');
  assert.equal(ruRes.diagnostic.cwdMismatchCalls, 1);
  assert.ok(ruRes.diagnostic.reasons[0].includes('не удалось сопоставить ни одного вызова'));
  assert.ok(!/потерянн\w*\s+тест/i.test(ruRes.diagnostic.reasons.join(' ')));
  const enRes = engine.parseLogContent(onlyMis, 1, 'only.jsonl', 0, 'en');
  assert.ok(enRes.diagnostic.reasons[0].includes('0 confirmed shell commands paired'));
  assert.ok(!/lost\s+test/i.test(enRes.diagnostic.reasons.join(' ')));
  const emptyRep = engine.analyze(ruRes.events, false, { cwdMismatchCalls: ruRes.cwdMismatchCandidates });
  assert.equal(emptyRep.unconfirmedCwdMismatchCount, 1);
  assert.equal(emptyRep.groups.length, 0);
}

// 44. Chronology ambiguity, project/command isolation, and canary privacy
{
  const base = 1767229260000;
  const isoRep = engine.analyze(
    [
      { agent: 'Claude Code', sessionId: 'Claude Code/CANARY_S', callId: 'c1', cwd: '/CANARY_A', cmd: 'npm test', startedAt: base, completedAt: base + 5000, t: base, status: 'ok', statusReason: 'tool_ok', ok: true, output: 'CANARY_OK', outputTruncated: false, model: null, fileSlot: 1, fileName: 'CANARY_F.jsonl', callRef: 'Строка 1', resultRef: 'Строка 2' },
      { agent: 'Claude Code', sessionId: 'Claude Code/other', callId: 'c2', cwd: '/CLEAN_B', cmd: 'npm test', startedAt: base, completedAt: base + 1000, t: base, status: 'ok', statusReason: 'tool_ok', ok: true, output: 'ok', outputTruncated: false, model: null, fileSlot: 1, fileName: 'b.jsonl', callRef: 'Строка 3', resultRef: 'Строка 4' },
    ],
    false,
    {
      cwdMismatchCalls: [
        { agent: 'Claude Code', sessionId: 'Claude Code/CANARY_S', callId: 'm2', cwd: '/CANARY_A', cmd: 'npm test', startedAt: base + 2000, fileSlot: 1, callRef: 'Строка 5' },
      ],
    }
  );
  const gA = isoRep.groups.find((gr) => gr.scope === '/CANARY_A');
  const gB = isoRep.groups.find((gr) => gr.scope === '/CLEAN_B');
  assert.equal(gA.unlinkedCwdMismatch.chronology, 'ambiguous');
  assert.equal(gB.unlinkedCwdMismatch, null);
  const handoffText = engine.buildCaseHandoff(gA, 'continuation_prompt', { locale: 'ru' }).text;
  assert.ok(!handoffText.includes('CANARY_'));
  assert.ok(!handoffText.includes('npm test'));
  assert.ok(handoffText.includes('хронология неоднозначна'));
}

// The separately imported tutorial must exercise both 0.6.0 features in the shipped engine.
{
  const name = '05-agent-checks.jsonl';
  const text = f(name);
  const batch = engine.parseBatch([{ name, size: Buffer.byteLength(text), text }], 'ru');
  const rep = engine.analyze(batch.events, false, { cwdMismatchCalls: batch.cwdMismatchCandidates });
  assert.equal(rep.unconfirmedCwdMismatchCount, 1);
  assert.deepEqual(rep.projects[0].compoundCheckHints.map(h => h.kind), ['cd_and_check']);
  const finding = engine.evaluateReviewFindings(rep).findings.find(fn => fn.reasonCode === 'later_call_cwd_mismatch');
  assert.ok(finding);
  assert.match(engine.renderFindingText(finding, 'ru').whatToCheck, /повторите команду [0-9]+/);
  assert.match(engine.renderFindingText(finding, 'ru', 'Команда 1 · UI').whatToCheck, /повторите команду 1 · UI/);
  assert.match(engine.renderFindingText(finding, 'ru', 'npm test').whatToCheck, /повторите npm test/);
}

console.log('62 checks passed (1 shipped tutorial + 16 baseline + 6 LoopNotch 0.2 + 3 LoopNotch 0.3 + 4 LoopNotch 0.3.1 + 5 LoopNotch 0.4.0 + 2 LoopNotch 0.4.1 + 4 LoopNotch 0.4.2 + 2 LoopNotch 0.5.0 + 6 LoopNotch 0.5.0 Codex review regressions + 2 LoopNotch 0.5.0 r3 evidence integrity + 1 LoopNotch 0.5.0 final handoff wording + 7 LoopNotch 0.6.0 compound-check hints + 3 LoopNotch 0.6.0 Claude cwd mismatch)');
