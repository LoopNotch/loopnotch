/* SPDX-License-Identifier: MPL-2.0 */
const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

const BENIGN_WRAPPERS = new Set([
  'env',
  'timeout',
  'time',
  'command',
  'nohup',
  'nice',
  'xvfb-run',
]);

const REJECTED_COMMANDS = new Set([
  'cat',
  'head',
  'tail',
  'less',
  'more',
  'bat',
  'ls',
  'll',
  'dir',
  'tree',
  'find',
  'fd',
  'rg',
  'grep',
  'egrep',
  'fgrep',
  'ag',
  'ack',
  'sed',
  'awk',
  'cut',
  'sort',
  'uniq',
  'wc',
  'tr',
  'diff',
  'stat',
  'file',
  'pwd',
  'cd',
  'mkdir',
  'rmdir',
  'rm',
  'cp',
  'mv',
  'ln',
  'touch',
  'chmod',
  'chown',
  'tar',
  'zip',
  'unzip',
  'echo',
  'printf',
  'true',
  'false',
  'sleep',
  'ps',
  'kill',
  'git',
  'gh',
  'curl',
  'wget',
  'jq',
  'xargs',
  'code',
  'vim',
  'nano',
  'open',
  'xdg-open',
  'man',
  'which',
  'whereis',
  'type',
]);

const DIRECT_RUNNERS = new Set([
  'pytest',
  'py.test',
  'vitest',
  'jest',
  'mocha',
  'ava',
  'tap',
  'playwright',
  'cypress',
  'tsc',
  'vue-tsc',
  'svelte-check',
  'pyright',
  'basedpyright',
  'mypy',
  'ruff',
  'flake8',
  'pylint',
  'bandit',
  'eslint',
  'oxlint',
  'stylelint',
  'rspec',
  'phpunit',
  'pest',
  'rubocop',
  'phpstan',
  'psalm',
  'shellcheck',
  'hadolint',
  'golangci-lint',
  'swiftlint',
  'ktlint',
  'ctest',
  'nosetests',
  'tox',
  'nox',
  'behave',
]);

const SIMPLE_LAUNCHERS = new Set(['npx', 'pnpx', 'bunx']);

const TWO_WORD_LAUNCHERS = new Map<string, Set<string>>([
  ['uv', new Set(['run'])],
  ['poetry', new Set(['run'])],
  ['pipenv', new Set(['run'])],
  ['bundle', new Set(['exec'])],
  ['pipx', new Set(['run'])],
  ['npm', new Set(['exec'])],
  ['pnpm', new Set(['exec', 'dlx'])],
  ['yarn', new Set(['exec'])],
]);

const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);

const PM_DIRECT_SUBCOMMANDS = new Set([
  'test',
  't',
  'tst',
  'check',
  'typecheck',
  'lint',
  'build',
  'verify',
]);

const PM_VERIFY_SCRIPTS = new Set([
  'test',
  'tests',
  'check',
  'typecheck',
  'type-check',
  'tsc',
  'lint',
  'build',
  'compile',
  'verify',
  'ci',
  'e2e',
  'unit',
  'integration',
  'spec',
  'format:check',
  'fmt:check',
]);

const PYTHON_VERIFY_MODULES = new Set([
  'pytest',
  'unittest',
  'mypy',
  'flake8',
  'ruff',
  'pylint',
  'pyright',
  'bandit',
  'doctest',
  'compileall',
  'tox',
  'nox',
  'behave',
]);

const CARGO_SUBCOMMANDS = new Set([
  'test',
  'nextest',
  'check',
  'clippy',
  'build',
  'audit',
  'deny',
]);

const GO_SUBCOMMANDS = new Set(['test', 'vet', 'build']);
const DOTNET_SUBCOMMANDS = new Set(['test', 'build']);
const JVM_TARGETS = new Set(['verify', 'test', 'check', 'build']);
const TASK_RUNNER_TARGETS = new Set([
  'test',
  'tests',
  'check',
  'lint',
  'build',
  'typecheck',
  'type-check',
  'verify',
]);
const MIX_SUBCOMMANDS = new Set(['test', 'compile', 'credo', 'dialyzer']);
const ZIG_SWIFT_SUBCOMMANDS = new Set(['test', 'build']);
const DART_FLUTTER_SUBCOMMANDS = new Set(['test', 'analyze', 'build']);
const BAZEL_SUBCOMMANDS = new Set(['test', 'build']);
const COMPOSER_SUBCOMMANDS = new Set(['test', 'check', 'lint', 'phpstan', 'psalm']);

const INSPECTION_FLAGS = new Set(['--help', '-h', '--version', '-V']);

/**
 * Tokenizes a shell command while respecting single/double quotes and backslash escapes.
 * Returns null when the string is empty or contains unquoted shell control operators.
 */
function tokenizeShellCommand(cmd: string): string[] | null {
  const tokens: string[] = [];
  let current = '';
  let inToken = false;
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]!;

    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === '\\' && i + 1 < cmd.length) {
        current += cmd[++i]!;
      } else if (ch === '`') {
        return null;
      } else if (ch === '$' && cmd[i + 1] === '(') {
        return null;
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === '\n' || ch === '\r') {
      return null;
    }
    if (ch === ';' || ch === '&' || ch === '|' || ch === '>' || ch === '<' || ch === '`') {
      return null;
    }
    if (ch === '$' && cmd[i + 1] === '(') {
      return null;
    }

    if (ch === ' ' || ch === '\t') {
      if (inToken) {
        tokens.push(current);
        current = '';
        inToken = false;
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }

    if (ch === '\\' && i + 1 < cmd.length) {
      const next = cmd[++i]!;
      if (next === '\n' || next === '\r') {
        return null;
      }
      current += next;
      inToken = true;
      continue;
    }

    current += ch;
    inToken = true;
  }

  if (quote !== null) {
    return null;
  }
  if (inToken) {
    tokens.push(current);
  }
  return tokens.length > 0 ? tokens : null;
}

function getExecutableBasename(token: string): string {
  const parts = token.split(/[/\\]/);
  return (parts[parts.length - 1] ?? '').toLowerCase();
}

function isVerificationScriptName(name: string): boolean {
  const lower = name.toLowerCase();
  if (PM_VERIFY_SCRIPTS.has(lower)) {
    return true;
  }
  if (lower.startsWith('test:')) {
    return lower.length > 5;
  }
  return (
    lower.endsWith(':test') ||
    lower.endsWith(':check') ||
    lower.endsWith(':lint') ||
    lower.endsWith(':build') ||
    lower.endsWith(':typecheck')
  );
}

/**
 * Peels leading KEY=VALUE env assignments and benign command wrappers.
 * Returns null when a wrapper performs a non-execution inspection (e.g. `command -v`).
 */
function peelEnvAndWrappers(tokens: string[]): string[] | null {
  let idx = 0;

  while (idx < tokens.length) {
    const tok = tokens[idx]!;
    if (ENV_ASSIGNMENT_RE.test(tok)) {
      idx++;
      continue;
    }

    const base = getExecutableBasename(tok);
    if (!BENIGN_WRAPPERS.has(base)) {
      break;
    }

    idx++;
    if (base === 'env') {
      while (idx < tokens.length) {
        const arg = tokens[idx]!;
        if (arg === '--') {
          idx++;
          break;
        }
        if (arg === '-u' || arg === '-C' || arg === '-S' || arg === '--unset' || arg === '--chdir') {
          idx += 2;
          continue;
        }
        if (arg.startsWith('-') || ENV_ASSIGNMENT_RE.test(arg)) {
          idx++;
          continue;
        }
        break;
      }
    } else if (base === 'timeout') {
      let sawDuration = false;
      while (idx < tokens.length) {
        const arg = tokens[idx]!;
        if (arg === '--') {
          idx++;
          break;
        }
        if (arg === '-s' || arg === '-k' || arg === '--signal' || arg === '--kill-after') {
          idx += 2;
          continue;
        }
        if (arg.startsWith('-')) {
          idx++;
          continue;
        }
        if (!sawDuration) {
          sawDuration = true;
          idx++;
          continue;
        }
        break;
      }
    } else if (base === 'nice') {
      while (idx < tokens.length) {
        const arg = tokens[idx]!;
        if (arg === '-n' || arg === '--adjustment') {
          idx += 2;
          continue;
        }
        if (arg.startsWith('-')) {
          idx++;
          continue;
        }
        break;
      }
    } else if (base === 'xvfb-run') {
      while (idx < tokens.length) {
        const arg = tokens[idx]!;
        if (arg === '-s' || arg === '-n' || arg === '-f' || arg === '-e' || arg === '--server-args') {
          idx += 2;
          continue;
        }
        if (arg.startsWith('-')) {
          idx++;
          continue;
        }
        break;
      }
    } else if (base === 'time') {
      while (idx < tokens.length && tokens[idx]!.startsWith('-')) {
        idx++;
      }
    } else if (base === 'command') {
      while (idx < tokens.length && tokens[idx]!.startsWith('-')) {
        const arg = tokens[idx]!;
        if (arg === '-v' || arg === '-V') {
          return null;
        }
        idx++;
      }
    }
  }

  return idx < tokens.length ? tokens.slice(idx) : null;
}

function skipLeadingFlags(
  args: string[],
  valueFlags: ReadonlySet<string> = new Set()
): string[] {
  let i = 0;
  while (i < args.length) {
    const arg = args[i]!;
    if (arg === '--') {
      i++;
      break;
    }
    if (valueFlags.has(arg)) {
      i += 2;
      continue;
    }
    if (arg.startsWith('-')) {
      i++;
      continue;
    }
    break;
  }
  return args.slice(i);
}

function isVerificationTokens(tokens: string[], depth = 0): boolean {
  if (depth > 4) {
    return false;
  }

  const peeled = peelEnvAndWrappers(tokens);
  if (!peeled || peeled.length === 0) {
    return false;
  }

  const args = peeled.slice(1);
  if (args.some((arg) => INSPECTION_FLAGS.has(arg))) {
    return false;
  }

  const exec = getExecutableBasename(peeled[0]!);
  if (!exec || REJECTED_COMMANDS.has(exec)) {
    return false;
  }

  // Launchers (single-word and two-word)
  if (SIMPLE_LAUNCHERS.has(exec)) {
    const rest = skipLeadingFlags(
      args,
      new Set(['-p', '--package', '-c', '--call', '--userconfig'])
    );
    return rest.length > 0 && isVerificationTokens(rest, depth + 1);
  }

  const twoWordSubs = TWO_WORD_LAUNCHERS.get(exec);
  if (twoWordSubs) {
    const pmValueFlags = new Set(['-C', '--cwd', '--prefix', '--filter', '--python', '-p']);
    const afterFlags = skipLeadingFlags(args, pmValueFlags);
    const sub = afterFlags[0]?.toLowerCase() ?? '';
    if (twoWordSubs.has(sub)) {
      const launched = skipLeadingFlags(
        afterFlags.slice(1),
        new Set(['--extra', '--with', '--group', '-p', '--package', '--python'])
      );
      return launched.length > 0 && isVerificationTokens(launched, depth + 1);
    }
  }

  // Special direct runners with subcommand/flag constraints
  if (exec === 'biome') {
    const firstPositional = skipLeadingFlags(args)[0]?.toLowerCase() ?? '';
    return firstPositional === 'check' || firstPositional === 'lint' || firstPositional === 'ci';
  }
  if (exec === 'prettier') {
    return args.includes('--check') || args.includes('-c');
  }
  if (exec === 'ruff') {
    const firstPositional = skipLeadingFlags(args)[0]?.toLowerCase() ?? '';
    if (firstPositional === 'format') {
      return args.includes('--check') || args.includes('--diff');
    }
    return firstPositional !== 'clean' && firstPositional !== 'version' && firstPositional !== 'help';
  }

  if (DIRECT_RUNNERS.has(exec)) {
    return true;
  }

  // Package managers (npm, pnpm, yarn, bun)
  if (PACKAGE_MANAGERS.has(exec)) {
    const afterFlags = skipLeadingFlags(
      args,
      new Set(['-C', '--cwd', '--prefix', '--filter'])
    );
    const sub = afterFlags[0]?.toLowerCase() ?? '';
    if (!sub) {
      return false;
    }
    if (PM_DIRECT_SUBCOMMANDS.has(sub)) {
      return true;
    }
    if (sub === 'run' || sub === 'run-script') {
      const scriptArgs = skipLeadingFlags(afterFlags.slice(1));
      const scriptName = scriptArgs[0] ?? '';
      return scriptName !== '' && isVerificationScriptName(scriptName);
    }
    if ((exec === 'pnpm' || exec === 'yarn' || exec === 'bun') && isVerificationScriptName(sub)) {
      return true;
    }
    return false;
  }

  // Python toolchains
  if (exec === 'python' || /^python3(?:\.\d+)*$/.test(exec)) {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;
      if (arg === '-m') {
        const mod = (args[i + 1] ?? '').toLowerCase();
        return PYTHON_VERIFY_MODULES.has(mod);
      }
      if (arg.startsWith('-m') && arg.length > 2) {
        return PYTHON_VERIFY_MODULES.has(arg.slice(2).toLowerCase());
      }
      if (!arg.startsWith('-')) {
        return false;
      }
      if (arg === '-W' || arg === '-X' || arg === '-Q') {
        i++;
      }
    }
    return false;
  }

  if (exec === 'node' || exec === 'nodejs') {
    return args.includes('--test') || args.includes('--check') || args.includes('-c');
  }

  if (exec === 'deno') {
    const sub = skipLeadingFlags(args)[0]?.toLowerCase() ?? '';
    return sub === 'test' || sub === 'check' || sub === 'lint';
  }

  if (exec === 'cargo') {
    let i = 0;
    while (i < args.length) {
      const arg = args[i]!;
      if (arg.startsWith('+') || arg.startsWith('-')) {
        i++;
        continue;
      }
      return CARGO_SUBCOMMANDS.has(arg.toLowerCase());
    }
    return false;
  }

  if (exec === 'go') {
    const sub = skipLeadingFlags(args)[0]?.toLowerCase() ?? '';
    return GO_SUBCOMMANDS.has(sub);
  }

  if (exec === 'dotnet') {
    const sub = skipLeadingFlags(args)[0]?.toLowerCase() ?? '';
    return DOTNET_SUBCOMMANDS.has(sub);
  }

  if (exec === 'gradle' || exec === 'gradlew' || exec === 'mvn' || exec === 'mvnw') {
    const positionals = args.filter((a) => !a.startsWith('-'));
    return positionals.some((tok) => {
      const lower = tok.toLowerCase();
      const tail = lower.includes(':') ? (lower.split(':').pop() ?? '') : lower;
      return JVM_TARGETS.has(tail);
    });
  }

  if (exec === 'make' || exec === 'just' || exec === 'task') {
    const rest = skipLeadingFlags(args, new Set(['-f', '-C', '-j', '-I', '-o', '-W', '--file', '--directory', '--justfile']));
    const targets = rest.filter((a) => !a.startsWith('-') && !ENV_ASSIGNMENT_RE.test(a));
    return targets.some((t) => TASK_RUNNER_TARGETS.has(t.toLowerCase()));
  }

  if (exec === 'mix') {
    const sub = skipLeadingFlags(args)[0]?.toLowerCase() ?? '';
    return MIX_SUBCOMMANDS.has(sub);
  }

  if (exec === 'zig' || exec === 'swift') {
    const sub = skipLeadingFlags(args)[0]?.toLowerCase() ?? '';
    return ZIG_SWIFT_SUBCOMMANDS.has(sub);
  }

  if (exec === 'flutter' || exec === 'dart') {
    const sub = skipLeadingFlags(args)[0]?.toLowerCase() ?? '';
    return DART_FLUTTER_SUBCOMMANDS.has(sub);
  }

  if (exec === 'bazel' || exec === 'buck2') {
    const sub = skipLeadingFlags(args)[0]?.toLowerCase() ?? '';
    return BAZEL_SUBCOMMANDS.has(sub);
  }

  if (exec === 'composer') {
    const afterFlags = skipLeadingFlags(args, new Set(['-d', '--working-dir']));
    const sub = afterFlags[0]?.toLowerCase() ?? '';
    if (COMPOSER_SUBCOMMANDS.has(sub)) {
      return true;
    }
    if (sub === 'run' || sub === 'run-script') {
      const script = skipLeadingFlags(afterFlags.slice(1))[0]?.toLowerCase() ?? '';
      return COMPOSER_SUBCOMMANDS.has(script);
    }
    return false;
  }

  return false;
}

/**
 * Conservatively determines whether a shell command executes a test, lint, typecheck,
 * or build verification runner (rejecting shell chains, inspection commands, and file readers).
 */
export function isVerificationCommand(cmd: string): boolean {
  const tokens = tokenizeShellCommand(cmd);
  if (!tokens) {
    return false;
  }
  return isVerificationTokens(tokens, 0);
}
