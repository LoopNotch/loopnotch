/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { APP_VERSION } from '../src/version';

type FsBuiltin = {
  existsSync(path: URL): boolean;
  readFileSync(path: URL, encoding: 'utf8'): string;
  readFileSync(path: URL): Uint8Array;
  readdirSync(path: URL, opts: { withFileTypes: boolean }): Array<{
    name: string;
    isDirectory(): boolean;
  }>;
};

type CryptoBuiltin = {
  createHash(algorithm: 'sha256'): {
    update(data: string, inputEncoding: 'utf8'): {
      digest(encoding: 'base64'): string;
      digest(encoding: 'hex'): string;
    };
    update(data: Uint8Array): {
      digest(encoding: 'hex'): string;
    };
  };
};

const nodeProcess = (
  globalThis as unknown as {
    process?: {
      getBuiltinModule?: (name: string) => unknown;
    };
  }
).process;

const fsBuiltin = nodeProcess?.getBuiltinModule?.('node:fs') as FsBuiltin | undefined;
const cryptoBuiltin = nodeProcess?.getBuiltinModule?.('node:crypto') as CryptoBuiltin | undefined;
const htmlUrl = new URL('../LoopNotch.html', import.meta.url);
const distHtmlUrl = new URL('../dist/LoopNotch.html', import.meta.url);
const sumsUrl = new URL('../dist/SHA256SUMS.txt', import.meta.url);
const pkgUrl = new URL('../package.json', import.meta.url);
const quickstartUrl = new URL('../docs/quickstart.txt', import.meta.url);
const docsIndexUrl = new URL('../docs/index.html', import.meta.url);
const srcUrl = new URL('../src/', import.meta.url);

function listZipEntries(zipBytes: Uint8Array): string[] {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const minOffset = Math.max(0, zipBytes.byteLength - 65557);
  let eocdOffset = -1;
  for (let i = zipBytes.byteLength - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Invalid ZIP archive: End of Central Directory record not found');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (cdOffset + cdSize > zipBytes.byteLength) {
    throw new Error('Invalid ZIP archive: Central Directory exceeds file bounds');
  }

  const decoder = new TextDecoder('utf-8', { fatal: true });
  const entries: string[] = [];
  let offset = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > cdOffset + cdSize || view.getUint32(offset, true) !== 0x02014b50) {
      throw new Error(`Invalid ZIP Central Directory header at entry ${i}`);
    }
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const nameStart = offset + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > cdOffset + cdSize) {
      throw new Error(`Invalid ZIP entry filename bounds at entry ${i}`);
    }
    entries.push(decoder.decode(zipBytes.subarray(nameStart, nameEnd)));
    offset = nameEnd + extraLen + commentLen;
  }
  return entries;
}

function collectSourceFiles(dirUrl: URL, extPattern: RegExp): Array<{ name: string; text: string }> {
  if (!fsBuiltin) return [];
  const files: Array<{ name: string; text: string }> = [];
  for (const entry of fsBuiltin.readdirSync(dirUrl, { withFileTypes: true })) {
    const childUrl = new URL(entry.name + (entry.isDirectory() ? '/' : ''), dirUrl);
    if (entry.isDirectory()) {
      files.push(...collectSourceFiles(childUrl, extPattern));
    } else if (extPattern.test(entry.name)) {
      files.push({
        name: childUrl.pathname,
        text: fsBuiltin.readFileSync(childUrl, 'utf8'),
      });
    }
  }
  return files;
}

function getDirectiveTokens(cspContent: string, directive: string): string[] {
  for (const part of cspContent.split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens[0]?.toLowerCase() === directive.toLowerCase()) {
      return tokens.slice(1);
    }
  }
  return [];
}

describe('LoopNotch.html standalone release bundle', () => {
  it('exists, enforces strict SHA-256 CSP, contains LoopNotch branding, and makes zero external/unsafe calls', () => {
    if (!fsBuiltin || !cryptoBuiltin) {
      throw new Error('node:fs or node:crypto builtin unavailable');
    }
    expect(fsBuiltin.existsSync(htmlUrl)).toBe(true);
    const html = fsBuiltin.readFileSync(htmlUrl, 'utf8');

    expect(html).not.toContain('unsafe-inline');
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("connect-src 'none'");
    expect(html).toContain('<title>LoopNotch');
    expect(html).not.toMatch(/\bcrossorigin\b/i);

    const cspMatch = html.match(
      /<meta\b[^>]*http-equiv\s*=\s*["']?Content-Security-Policy["']?[^>]*\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>/i
    );
    const cspContent = cspMatch?.[1] ?? cspMatch?.[2] ?? '';
    expect(cspContent.length).toBeGreaterThan(0);

    const scriptTokens = getDirectiveTokens(cspContent, 'script-src');
    const styleTokens = getDirectiveTokens(cspContent, 'style-src');

    const scriptMatches = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    expect(scriptMatches.length).toBeGreaterThan(0);
    for (const match of scriptMatches) {
      const attrs = match[1] ?? '';
      const body = match[2] ?? '';
      expect(attrs).not.toMatch(/\bsrc\s*=/i);
      const digest = cryptoBuiltin.createHash('sha256').update(body, 'utf8').digest('base64');
      expect(scriptTokens).toContain(`'sha256-${digest}'`);
    }

    const styleMatches = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)];
    expect(styleMatches.length).toBeGreaterThan(0);
    for (const match of styleMatches) {
      const body = match[1] ?? '';
      const digest = cryptoBuiltin.createHash('sha256').update(body, 'utf8').digest('base64');
      expect(styleTokens).toContain(`'sha256-${digest}'`);
    }

    const htmlMarkupOnly = html
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '<script></script>')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '<style></style>');
    expect(htmlMarkupOnly).not.toMatch(/\bstyle\s*=\s*["']/i);
    expect(htmlMarkupOnly).not.toMatch(/\bon[a-z]+\s*=/i);

    const htmlWithoutXmlNs = html.replace(
      /http:\/\/www\.w3\.org\/(?:2000\/svg|1998\/Math\/MathML|1999\/xhtml)/g,
      ''
    );
    expect(htmlWithoutXmlNs).not.toMatch(/https?:\/\/[^\s"'<>]+/i);

    const js = scriptMatches.map((m) => m[2] ?? '').join('\n');
    expect(js.length).toBeGreaterThan(1000);
    expect(js).not.toMatch(/(?:window|globalThis)\.(?:localStorage|sessionStorage|indexedDB)\b/);
    expect(js).not.toMatch(/\b(?:localStorage|sessionStorage)\s*(?:\.|\[)/);
    expect(js).not.toMatch(/\bindexedDB\s*\./);
    expect(js).not.toMatch(/\bfetch\s*\(/);
    expect(js).not.toMatch(/\bXMLHttpRequest\b/);

    const tsxFiles = collectSourceFiles(srcUrl, /\.tsx$/);
    expect(tsxFiles.length).toBeGreaterThan(0);
    for (const file of tsxFiles) {
      expect(file.text, `Inline style="..." attribute found in ${file.name}`).not.toMatch(
        /\bstyle\s*=/
      );
    }

    const appSources = collectSourceFiles(srcUrl, /\.(ts|tsx)$/)
      .map((f) => f.text)
      .join('\n');
    expect(appSources).not.toMatch(/dangerouslySetInnerHTML/);
    expect(appSources).not.toMatch(/\.innerHTML\b/);
  });

  it('packages a clean release ZIP and matching SHA256SUMS.txt with zero leaked study, temp, or private artifacts', () => {
    if (!fsBuiltin || !cryptoBuiltin) {
      throw new Error('node:fs or node:crypto builtin unavailable');
    }

    const pkg = JSON.parse(fsBuiltin.readFileSync(pkgUrl, 'utf8')) as { version?: unknown };
    expect(typeof pkg.version).toBe('string');
    const version = String(pkg.version ?? '');
    expect(version.length).toBeGreaterThan(0);
    expect(APP_VERSION).toBe(version);

    const bundleName = `LoopNotch-${version}-bundle.zip`;
    const bundleZipUrl = new URL(`../dist/${bundleName}`, import.meta.url);

    expect(fsBuiltin.existsSync(distHtmlUrl)).toBe(true);
    expect(fsBuiltin.existsSync(bundleZipUrl)).toBe(true);
    expect(fsBuiltin.existsSync(sumsUrl)).toBe(true);

    const rootHtmlBytes = fsBuiltin.readFileSync(htmlUrl);
    const distHtmlBytes = fsBuiltin.readFileSync(distHtmlUrl);
    const zipBytes = fsBuiltin.readFileSync(bundleZipUrl);

    const rootHtmlHex = cryptoBuiltin.createHash('sha256').update(rootHtmlBytes).digest('hex');
    const distHtmlHex = cryptoBuiltin.createHash('sha256').update(distHtmlBytes).digest('hex');
    const zipHex = cryptoBuiltin.createHash('sha256').update(zipBytes).digest('hex');
    expect(rootHtmlHex).toBe(distHtmlHex);

    const sumsLines = fsBuiltin
      .readFileSync(sumsUrl, 'utf8')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);
    expect(sumsLines).toEqual([
      `${distHtmlHex}  LoopNotch.html`,
      `${zipHex}  ${bundleName}`,
    ]);

    const entries = listZipEntries(zipBytes);
    expect(entries.length).toBeGreaterThan(0);
    expect(new Set(entries).size).toBe(entries.length);

    const requiredEntries = [
      'START.txt',
      'LoopNotch.html',
      'THIRD_PARTY_NOTICES.txt',
      'Tests.cjs',
      'dist/loopnotch-engine.cjs',
      'LICENSE',
      'docs/index.html',
      'examples/01-codex.jsonl',
      'examples/02-claude.jsonl',
      'examples/03-opencode.json',
      'examples/04-antigravity.jsonl',
      'examples/05-agent-checks.jsonl',
    ];
    for (const required of requiredEntries) {
      expect(entries, `Missing required release entry ${required}`).toContain(required);
    }

    const allowedExact = new Set(requiredEntries);
    const allowedExamplePattern = /^examples\/[0-9]{2}-[a-z0-9-]+\.(?:jsonl|json)$/;
    const forbiddenPathPatterns: RegExp[] = [
      /^(?:\.git|\.github|\.env|node_modules|src|tests|scripts)(?:\/|$)/i,
      /\.(?:tmp|log|bak|orig|swp|zst|sqlite|db|zip|tgz|tar|gz|png|jpg|jpeg|webp|pdf|env)$/i,
      /(?:^|\/)(?:\.DS_Store|\.env(?:\.|$)|PROJECT_BRIEF|check\.cjs|results\.json|all\.json|study|controls|fixtures|handoff|private|secret|real[-_]?logs?)/i,
    ];

    for (const entry of entries) {
      expect(entry, `Unsafe path in ZIP: ${entry}`).not.toContain('..');
      expect(entry, `Absolute path in ZIP: ${entry}`).not.toMatch(/^\//);
      expect(entry, `Backslash in ZIP path: ${entry}`).not.toContain('\\');

      const isAllowed = allowedExact.has(entry) || allowedExamplePattern.test(entry);
      expect(isAllowed, `Unexpected file leaked into release ZIP: ${entry}`).toBe(true);

      for (const forbidden of forbiddenPathPatterns) {
        expect(entry, `Forbidden artifact pattern matched ZIP entry: ${entry}`).not.toMatch(
          forbidden
        );
      }
    }

    const quickstart = fsBuiltin.readFileSync(quickstartUrl, 'utf8');
    expect(quickstart.startsWith(`LoopNotch ${version}`)).toBe(true);

    const docsHtml = fsBuiltin.readFileSync(docsIndexUrl, 'utf8');
    expect(docsHtml).toContain(`<span class="version-pill">${version}</span>`);
    const docsMarkupOnly = docsHtml
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '<script></script>')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '<style></style>');
    expect(docsMarkupOnly).not.toMatch(/\bstyle\s*=\s*["']/i);
    expect(docsMarkupOnly).not.toMatch(/\bon[a-z]+\s*=/i);
    expect(docsMarkupOnly).not.toMatch(/<script\b[^>]*\bsrc\s*=/i);
    expect(docsMarkupOnly).not.toMatch(/<link\b[^>]*\bhref\s*=\s*["']https?:\/\//i);
    expect(docsHtml).not.toMatch(/\bfetch\s*\(/);
    expect(docsHtml).not.toMatch(/\bXMLHttpRequest\b/);
    expect(docsHtml).not.toMatch(/\b(?:localStorage|sessionStorage|indexedDB)\s*(?:\.|\[)/);
  });
});
