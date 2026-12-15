/* SPDX-License-Identifier: MPL-2.0 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = pkg.version;
if (!version || typeof version !== 'string') {
  throw new Error('package.json is missing a valid version');
}

const distDir = path.join(root, 'dist');
const distIndex = path.join(distDir, 'index.html');
const distHtml = path.join(distDir, 'LoopNotch.html');
const rootHtml = path.join(root, 'LoopNotch.html');
const engineCjs = path.join(distDir, 'loopnotch-engine.cjs');
const bundleZip = path.join(distDir, `LoopNotch-${version}-bundle.zip`);
const sumsPath = path.join(distDir, 'SHA256SUMS.txt');

if (!fs.existsSync(distIndex)) {
  throw new Error('dist/index.html not found; run vite build first');
}

let html = fs.readFileSync(distIndex, 'utf8');
// Ensure inline script/style tags carry no crossorigin attribute that could interfere on file://
html = html.replace(
  /<(script|style)([^>]*?)\s+crossorigin(?:=(?:"[^"]*"|'[^']*'|[^\s>]*))?([^>]*)>/gi,
  '<$1$2$3>'
);

if (/\bcrossorigin\b/i.test(html)) {
  throw new Error('Built HTML still contains a crossorigin attribute');
}
if (html.includes('unsafe-inline')) {
  throw new Error("Built HTML must not contain 'unsafe-inline'");
}

const cspMetaMatch = html.match(
  /<meta\b[^>]*http-equiv\s*=\s*["']?Content-Security-Policy["']?[^>]*\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>/i
);
const cspContent = cspMetaMatch?.[1] ?? cspMetaMatch?.[2] ?? '';
if (!cspContent.includes("default-src 'none'") || !cspContent.includes("connect-src 'none'")) {
  throw new Error('Built HTML is missing strict Content-Security-Policy meta tag');
}

function parseDirectiveTokens(csp, directive) {
  for (const part of csp.split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens[0]?.toLowerCase() === directive.toLowerCase()) {
      return tokens.slice(1);
    }
  }
  return [];
}

function sha256Token(body) {
  return `'sha256-${crypto.createHash('sha256').update(body, 'utf8').digest('base64')}'`;
}

function verifyTagHashes(tagName, directive) {
  const re = new RegExp(`<${tagName}\\b([^>]*)>([\\s\\S]*?)<\\/${tagName}>`, 'gi');
  const allowed = new Set(parseDirectiveTokens(cspContent, directive));
  let count = 0;
  for (const match of html.matchAll(re)) {
    const attrs = match[1] ?? '';
    if (tagName === 'script' && /\bsrc\s*=/i.test(attrs)) {
      throw new Error('Built HTML must not reference external scripts');
    }
    const body = match[2] ?? '';
    const token = sha256Token(body);
    if (!allowed.has(token)) {
      throw new Error(`CSP ${directive} is missing hash ${token} for inline <${tagName}>`);
    }
    count++;
  }
  if (count === 0) {
    throw new Error(`Built HTML contains no inline <${tagName}> blocks`);
  }
}

verifyTagHashes('script', 'script-src');
verifyTagHashes('style', 'style-src');

const htmlMarkupOnly = html
  .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '<script></script>')
  .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '<style></style>');

if (/\bstyle\s*=\s*["']/i.test(htmlMarkupOnly)) {
  throw new Error('Built HTML must not contain inline style="..." attributes');
}
if (/\bon[a-z]+\s*=/i.test(htmlMarkupOnly)) {
  throw new Error('Built HTML must not contain inline event handler attributes (on*=)');
}
if (!html.includes('LoopNotch')) {
  throw new Error('Built HTML is missing LoopNotch branding');
}
const htmlWithoutXmlNs = html.replace(
  /http:\/\/www\.w3\.org\/(?:2000\/svg|1998\/Math\/MathML|1999\/xhtml)/g,
  ''
);
if (/https?:\/\/[^\s"'<>]+/i.test(htmlWithoutXmlNs)) {
  throw new Error('Built HTML contains an unexpected external http(s) URL');
}

// Carry the bundled runtime's notice in standalone downloads as well as the ZIP.
const notices = fs.readFileSync(path.join(root, 'THIRD_PARTY_NOTICES.txt'), 'utf8');
if (notices.includes('-->')) throw new Error('Invalid notice for HTML comment');
html = html.replace('</head>', () => `<!--\n${notices}-->\n  </head>`);
fs.writeFileSync(distHtml, html, 'utf8');
fs.writeFileSync(rootHtml, html, 'utf8');

if (!fs.existsSync(engineCjs)) {
  throw new Error('dist/loopnotch-engine.cjs not found; run build:engine first');
}

if (fs.existsSync(bundleZip)) {
  fs.unlinkSync(bundleZip);
}

const pyZipScript = `
import os, sys, zipfile
root, out_zip = sys.argv[1], sys.argv[2]
items = ['LoopNotch.html', 'THIRD_PARTY_NOTICES.txt', 'Tests.cjs', 'examples', os.path.join('dist', 'loopnotch-engine.cjs')]
if os.path.isfile(os.path.join(root, 'LICENSE')):
    items.append('LICENSE')
docs_index = os.path.join('docs', 'index.html')
if os.path.isfile(os.path.join(root, docs_index)):
    items.append(docs_index)
with zipfile.ZipFile(out_zip, 'w', compression=zipfile.ZIP_DEFLATED) as zf:
    zf.write(os.path.join(root, 'docs', 'quickstart.txt'), 'START.txt')
    for rel in items:
        full = os.path.join(root, rel)
        if os.path.isdir(full):
            for dirpath, _, filenames in os.walk(full):
                for name in sorted(filenames):
                    fpath = os.path.join(dirpath, name)
                    zf.write(fpath, os.path.relpath(fpath, root))
        elif os.path.isfile(full):
            zf.write(full, rel)
`;

execFileSync('python3', ['-c', pyZipScript, root, bundleZip], { stdio: 'inherit' });

function fileSha256Hex(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

const sumsContent = [
  `${fileSha256Hex(distHtml)}  LoopNotch.html`,
  `${fileSha256Hex(bundleZip)}  ${path.basename(bundleZip)}`,
  '',
].join('\n');
fs.writeFileSync(sumsPath, sumsContent, 'utf8');

console.log(
  `Packaged LoopNotch.html, dist/LoopNotch.html, dist/${path.basename(bundleZip)}, and dist/SHA256SUMS.txt`
);
