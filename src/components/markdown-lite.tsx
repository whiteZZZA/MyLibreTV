'use client';

import type { ReactNode } from 'react';

/**
 * 极简 Markdown 渲染（用于展示 GitHub Release 更新说明）：
 * 支持标题 / 列表 / 引用 / 分割线 / 代码块 / 粗体 / 行内代码 / 链接。
 * 不解析原始 HTML，直接生成 React 节点，避免注入风险。
 */
function inline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
  let last = 0;
  let key = 0;
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(text))) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    const token = m[0];
    if (token.startsWith('**')) {
      nodes.push(
        <strong key={key++} className="font-semibold text-content">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('`')) {
      nodes.push(
        <code key={key++} className="rounded bg-chip px-1 py-0.5 font-mono text-[0.85em]">
          {token.slice(1, -1)}
        </code>,
      );
    } else {
      const mm = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(token);
      if (mm) {
        nodes.push(
          <a
            key={key++}
            href={mm[2]}
            target="_blank"
            rel="noopener noreferrer"
            className="text-accent underline underline-offset-2"
          >
            {mm[1]}
          </a>,
        );
      } else {
        nodes.push(token);
      }
    }
    last = m.index + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export function MarkdownLite({ text }: { text: string }) {
  const lines = String(text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) {
        code.push(lines[i]);
        i++;
      }
      i++;
      blocks.push(
        <pre key={key++} className="my-2 overflow-x-auto rounded-lg border border-line bg-chip p-2.5 text-xs leading-relaxed">
          <code>{code.join('\n')}</code>
        </pre>,
      );
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      const level = h[1].length;
      const cls =
        level <= 1
          ? 'mt-1 mb-2 text-lg font-bold'
          : level === 2
            ? 'mt-3 mb-1.5 text-base font-semibold'
            : 'mt-2.5 mb-1 text-sm font-semibold';
      blocks.push(
        <div key={key++} className={cls}>
          {inline(h[2].trim())}
        </div>,
      );
      i++;
      continue;
    }
    if (/^\s*(?:---|\*\*\*)\s*$/.test(line)) {
      blocks.push(<hr key={key++} className="my-2.5 border-line" />);
      i++;
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      blocks.push(
        <blockquote key={key++} className="my-2 border-l-2 border-line pl-3 text-xs text-muted">
          {inline(buf.join(' '))}
        </blockquote>,
      );
      continue;
    }
    if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*(?:[-*+]|\d+[.)])\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*(?:[-*+]|\d+[.)])\s+/, ''));
        i++;
        while (
          i < lines.length &&
          /^\s{2,}\S/.test(lines[i]) &&
          !/^\s*(?:[-*+]|\d+[.)])\s+/.test(lines[i])
        ) {
          items[items.length - 1] += ' ' + lines[i].trim();
          i++;
        }
      }
      const listClass = ordered ? 'list-decimal' : 'list-disc';
      blocks.push(
        ordered ? (
          <ol key={key++} className={`${listClass} my-1.5 space-y-1 pl-5`}>
            {items.map((it, j) => (
              <li key={j}>{inline(it)}</li>
            ))}
          </ol>
        ) : (
          <ul key={key++} className={`${listClass} my-1.5 space-y-1 pl-5`}>
            {items.map((it, j) => (
              <li key={j}>{inline(it)}</li>
            ))}
          </ul>
        ),
      );
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const buf: string[] = [line];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\s*(?:```|#{1,4}\s|[-*+]\s|\d+[.)]\s|>|---|\*\*\*)/.test(lines[i])
    ) {
      buf.push(lines[i]);
      i++;
    }
    blocks.push(
      <p key={key++} className="my-1.5 leading-relaxed">
        {inline(buf.join(' '))}
      </p>,
    );
  }
  return <div className="break-words text-sm text-content">{blocks}</div>;
}
