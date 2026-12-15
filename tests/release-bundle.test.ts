/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';

type FsBuiltin = {
  existsSync(path: URL): boolean;
  readFileSync(path: URL, encoding: 'utf8'): string;
  readdirSync(path: URL, opts: { withFileTypes: boolean }): Array<{
    name: string;
    isDirectory(): boolean;
  }>;
};

type CryptoBuiltin = {
  createHash(algorithm: 'sha256'): {
    update(data: string, inputEncoding: 'utf8'): {
      digest(encoding: 'base64'): string;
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
const srcUrl = new URL('../src/', import.meta.url);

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
});
