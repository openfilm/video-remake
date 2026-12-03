#!/usr/bin/env node
// The READMEs, from one source a language (docs/readme/<language>.md):
//   skills/video-remake/README*.md   plain Markdown, what OpenFilm's Community page shows after the skill's words;
//   README*.md                       GitHub's: a header (the title, its two lines under it, the version and the
//                                    languages), centred pictures with their captions, and the questions folded.
// In the source, a line starting `@github` is only GitHub's and one starting `@app` only the Community page's; a
// picture alone on its line is shown whole, its alt text its caption; a whole line in <sub> is small on GitHub and
// plain on the Community page, which shows no HTML. `--check` fails when a README is out of date.
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const skill = 'skills/video-remake';
const { version } = JSON.parse(readFileSync(join(root, skill, 'openfilm.json'), 'utf8'));
const sources = join(root, 'docs', 'readme');
const languages = readdirSync(sources).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)).sort((a, b) => (a === 'en' ? -1 : b === 'en' ? 1 : a.localeCompare(b)));
const named = (language) => (language === 'en' ? 'README.md' : `README.${language}.md`);
const spoken = { en: 'English', 'zh-CN': '简体中文' };

/** The Community page's: plain Markdown, its pictures in the skill's folder as written, the line under the title bold. */
function forApp(text) {
  const lines = text.split('\n').filter((line) => !/^@github( |$)/.test(line)).map((line) => line.replace(/^@app( |$)/, '').replace(/^<sub>(.*)<\/sub>$/, '$1'));
  const title = lines.findIndex((line) => line.startsWith('# '));
  const tagline = lines.findIndex((line, i) => i > title && line.trim());
  if (title >= 0 && tagline > title) lines[tagline] = `**${lines[tagline].trim()}**`;
  return lines.join('\n');
}

/** A heading's anchor as github.com makes it. */
const anchor = (heading) => heading.replace(/<[^>]+>/g, '').trim().toLowerCase().replace(/[^\p{L}\p{N}\- _]/gu, '').replace(/ /g, '-');

/** GitHub's: the header, the pictures centred and captioned, paths from the repository's top, questions folded. */
function forGitHub(text, language) {
  const lines = text.split('\n').filter((line) => !/^@app( |$)/.test(line)).map((line) => line.replace(/^@github( |$)/, ''));
  /* the title and the two lines under it become the header */
  const title = lines.findIndex((line) => line.startsWith('# '));
  const tagline = lines.findIndex((line, i) => i > title && line.trim());
  const subtitle = lines.findIndex((line, i) => i > tagline && line.trim());
  const name = lines[title].slice(2).trim();
  const all = languages.map((l) => (l === language ? spoken[l] ?? l : `<a href="${named(l)}">${spoken[l] ?? l}</a>`)).join(' · ');
  const start = lines.find((line) => /^## (Quick start|快速开始)\s*$/.test(line));
  const badge = (label, value, color, link) => `<a href="${link}"><img alt="${label}: ${value}" src="https://img.shields.io/badge/${encodeURIComponent(label.replace(/-/g, '--'))}-${encodeURIComponent(value.replace(/-/g, '--'))}-${color}"></a>`;
  const header = [
    `<h1 align="center">${name}</h1>`,
    '',
    `<h3 align="center">${lines[tagline].trim()}</h3>`,
    '',
    `<p align="center">${lines[subtitle].trim()}</p>`,
    '',
    '<p align="center">',
    `  ${badge('version', version, '00bec8', 'CHANGELOG.md')}`,
    `  ${badge('license', 'MIT', '3f3f46', 'LICENSE')}`,
    `  ${badge('runs in', 'OpenFilm · any agent', '18181b', start ? `#${anchor(start.slice(3))}` : '#')}`,
    '</p>',
    '',
    `<p align="center">${all}</p>`,
  ];
  const body = lines.slice(subtitle + 1);
  const out = [];
  let folding = false, open = false;
  for (const line of body) {
    if (/^## /.test(line)) {
      /* a heading right after </details> would be read as part of it: a blank line between */
      if (open) { out.push('', '</details>', ''); open = false; }
      folding = /^## (FAQ|常见问题)\s*$/.test(line);
      out.push(line);
      continue;
    }
    if (folding && /^### /.test(line)) {
      if (open) out.push('', '</details>');
      out.push(`<details><summary><b>${line.slice(4).trim()}</b></summary>`);
      open = true;
      continue;
    }
    const picture = /^!\[([^\]]*)\]\((media\/[^)\s]+)\)\s*$/.exec(line);
    if (picture) {
      out.push('<p align="center">', `  <img src="${skill}/${picture[2]}" alt="${picture[1].replace(/"/g, '&quot;')}">`, picture[1] ? `  <br><sub>${picture[1]}</sub>` : '', '</p>');
      continue;
    }
    out.push(line.replace(/\]\((media\/)/g, `](${skill}/$1`));
  }
  if (open) out.push('', '</details>');
  return `${[...header, ...out].join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}

const stale = [];
for (const language of languages) {
  const text = readFileSync(join(sources, `${language}.md`), 'utf8');
  for (const [path, made] of [[join(skill, named(language)), `${forApp(text).replace(/\n{3,}/g, '\n\n').trim()}\n`], [named(language), forGitHub(text, language)]]) {
    const at = join(root, path);
    if (existsSync(at) && readFileSync(at, 'utf8') === made) continue;
    if (process.argv.includes('--check')) stale.push(path); else { writeFileSync(at, made); console.log(`wrote ${path}`); }
  }
}
if (stale.length) { console.error(`out of date: ${stale.join(', ')} (node scripts/readme.mjs)`); process.exit(1); }
