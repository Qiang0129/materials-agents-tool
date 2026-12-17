/**
 * Safe DOM-only Markdown renderer with block-level incremental DOM reuse for streaming.
 * All untrusted model output is inserted via TextNodes; HTML tags are NEVER executed.
 */

function appendInline(parent: Node, raw: string, depth = 0): void {
  const source = String(raw ?? "");
  if (depth > 4 || source.length > 32000) {
    parent.appendChild(document.createTextNode(source));
    return;
  }

  const regex =
    /`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*\n]+)\*\*|__([^_\n]+)__|~~([^~\n]+)~~|\*([^*\n]+)\*|_([^_\n]+)_/g;
  let offset = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(source)) !== null) {
    if (match.index > offset) {
      parent.appendChild(document.createTextNode(source.slice(offset, match.index)));
    }
    if (match[1] !== undefined) {
      const code = document.createElement("code");
      code.textContent = match[1];
      parent.appendChild(code);
    } else if (match[2] !== undefined && match[3] !== undefined) {
      const url = match[3];
      if (/^https?:\/\//i.test(url) && url.length <= 2048) {
        const a = document.createElement("a");
        a.href = url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.textContent = match[2];
        parent.appendChild(a);
      } else {
        parent.appendChild(document.createTextNode(match[0]));
      }
    } else {
      const tag =
        match[6] !== undefined
          ? "del"
          : match[4] !== undefined || match[5] !== undefined
            ? "strong"
            : "em";
      const el = document.createElement(tag);
      appendInline(el, match[4] ?? match[5] ?? match[6] ?? match[7] ?? match[8] ?? "", depth + 1);
      parent.appendChild(el);
    }
    offset = regex.lastIndex;
  }

  if (offset < source.length) {
    parent.appendChild(document.createTextNode(source.slice(offset)));
  }
}

function splitTableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.replace(/\\\|/g, "|").trim());
}

function isTableDelimiter(line: string): boolean {
  const cells = splitTableCells(line);
  return cells.length > 1 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function isSpecialLine(lines: string[], idx: number): boolean {
  const line = lines[idx] || "";
  return (
    /^\s{0,3}(?:#{1,6}\s|```|~~~|>|[-*+]\s|\d+\.\s)/.test(line) ||
    /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line) ||
    (idx + 1 < lines.length && line.includes("|") && isTableDelimiter(lines[idx + 1]))
  );
}

/**
 * Splits normalized Markdown source into top-level raw block segments so unchanged leading
 * blocks can keep their live DOM elements intact while streaming appends to the final block.
 */
export function splitMarkdownBlocks(source: string): string[] {
  const lines = String(source ?? "").replace(/\r\n?/g, "\n").split("\n");
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    const start = i;
    const fence = line.match(/^\s{0,3}(`{3,}|~{3,})([^`]*)$/);
    if (fence) {
      const marker = fence[1][0];
      const minLen = fence[1].length;
      i++;
      const endRe = new RegExp(`^\\s{0,3}${marker === "`" ? "`" : "~"}{${minLen},}\\s*$`);
      while (i < lines.length && !endRe.test(lines[i])) {
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(lines.slice(start, i).join("\n"));
      continue;
    }

    if (/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.test(line)) {
      i++;
      blocks.push(lines.slice(start, i).join("\n"));
      continue;
    }

    if (/^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      i++;
      blocks.push(lines.slice(start, i).join("\n"));
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length && isTableDelimiter(lines[i + 1])) {
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        i++;
      }
      blocks.push(lines.slice(start, i).join("\n"));
      continue;
    }

    if (/^\s{0,3}>\s?/.test(line)) {
      while (i < lines.length && /^\s{0,3}>\s?/.test(lines[i])) {
        i++;
      }
      blocks.push(lines.slice(start, i).join("\n"));
      continue;
    }

    const listMatch = line.match(/^(\s{0,6})([-*+]|\d+\.)\s+(.+)$/);
    if (listMatch) {
      const ordered = /\d/.test(listMatch[2][0]);
      while (i < lines.length) {
        const item = lines[i].match(/^(\s{0,6})([-*+]|\d+\.)\s+(.+)$/);
        if (!item || /\d/.test(item[2][0]) !== ordered || item[1].length !== listMatch[1].length) break;
        i++;
      }
      blocks.push(lines.slice(start, i).join("\n"));
      continue;
    }

    while (i < lines.length && lines[i].trim() && (i === start || !isSpecialLine(lines, i))) {
      i++;
    }
    if (i > start) {
      blocks.push(lines.slice(start, i).join("\n"));
    } else {
      i++;
    }
  }

  return blocks;
}

function renderMarkdownBlock(rawBlock: string, depth: number): HTMLElement | null {
  const lines = rawBlock.split("\n");
  const first = lines[0] ?? "";
  if (!first.trim()) return null;

  const fence = first.match(/^\s{0,3}(`{3,}|~{3,})([^`]*)$/);
  if (fence) {
    const marker = fence[1][0];
    const minLen = fence[1].length;
    const endRe = new RegExp(`^\\s{0,3}${marker === "`" ? "`" : "~"}{${minLen},}\\s*$`);
    const lastIdx = lines.length > 1 && endRe.test(lines[lines.length - 1]) ? lines.length - 1 : lines.length;
    const pre = document.createElement("pre");
    const code = document.createElement("code");
    code.textContent = lines.slice(1, lastIdx).join("\n");
    pre.appendChild(code);
    return pre;
  }

  const heading = first.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
  if (heading && lines.length === 1) {
    const h = document.createElement(`h${heading[1].length}`);
    appendInline(h, heading[2]);
    return h;
  }

  if (/^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(first) && lines.length === 1) {
    return document.createElement("hr");
  }

  if (first.includes("|") && lines.length >= 2 && isTableDelimiter(lines[1])) {
    const headers = splitTableCells(first);
    const wrap = document.createElement("div");
    wrap.className = "md-table-wrap";
    const table = document.createElement("table");
    const thead = document.createElement("thead");
    const tr = document.createElement("tr");
    for (const h of headers) {
      const th = document.createElement("th");
      appendInline(th, h);
      tr.appendChild(th);
    }
    thead.appendChild(tr);
    table.appendChild(thead);
    const tbody = document.createElement("tbody");
    for (let r = 2; r < lines.length; r++) {
      const row = document.createElement("tr");
      const cells = splitTableCells(lines[r]);
      for (let c = 0; c < headers.length; c++) {
        const td = document.createElement("td");
        appendInline(td, cells[c] || "");
        row.appendChild(td);
      }
      tbody.appendChild(row);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    return wrap;
  }

  if (/^\s{0,3}>\s?/.test(first)) {
    const quoted = lines.map((l) => l.replace(/^\s{0,3}>\s?/, ""));
    const bq = document.createElement("blockquote");
    if (depth < 3) {
      renderSafeMarkdown(bq, quoted.join("\n"), depth + 1);
    } else {
      appendInline(bq, quoted.join(" "));
    }
    return bq;
  }

  const listMatch = first.match(/^(\s{0,6})([-*+]|\d+\.)\s+(.+)$/);
  if (listMatch) {
    const ordered = /\d/.test(listMatch[2][0]);
    const list = document.createElement(ordered ? "ol" : "ul");
    for (const l of lines) {
      const item = l.match(/^(\s{0,6})([-*+]|\d+\.)\s+(.+)$/);
      if (!item) continue;
      const li = document.createElement("li");
      appendInline(li, item[3]);
      list.appendChild(li);
    }
    return list;
  }

  const trimmed = lines.map((l) => l.trim()).filter(Boolean);
  if (!trimmed.length) return null;
  const p = document.createElement("p");
  appendInline(p, trimmed.join(" "));
  return p;
}

/**
 * Patches an active streaming block element in place when its outer tag stays the same,
 * preventing unnecessary remounts so the trailing streaming caret CSS animation stays smooth
 * and horizontally scrolled `<pre>` code blocks do not jump back to column 0.
 */
function patchBlockElementInPlace(existing: HTMLElement, next: HTMLElement): HTMLElement {
  if (existing.tagName !== next.tagName) {
    existing.replaceWith(next);
    return next;
  }
  const tag = existing.tagName.toUpperCase();
  if (tag === "PRE") {
    const prevCode = existing.firstChild as HTMLElement | null;
    const nextCode = next.firstChild as HTMLElement | null;
    if (prevCode && nextCode && prevCode.tagName?.toUpperCase() === "CODE") {
      prevCode.textContent = nextCode.textContent;
      return existing;
    }
  }
  if (tag === "P" || /^H[1-6]$/.test(tag)) {
    existing.replaceChildren(...Array.from(next.childNodes));
    return existing;
  }
  if (tag === "UL" || tag === "OL") {
    const prevItems = Array.from(existing.childNodes);
    const nextItems = Array.from(next.childNodes);
    const maxReusable = Math.max(0, Math.min(prevItems.length, nextItems.length) - 1);
    let prefix = 0;
    while (
      prefix < maxReusable &&
      prevItems[prefix].textContent === nextItems[prefix].textContent
    ) {
      prefix++;
    }
    while (existing.childNodes.length > nextItems.length) {
      existing.lastChild!.remove();
    }
    for (let idx = prefix; idx < nextItems.length; idx++) {
      const nextLi = nextItems[idx] as HTMLElement;
      const curLi = existing.childNodes[idx] as HTMLElement | undefined;
      if (curLi && curLi.tagName?.toUpperCase() === "LI") {
        curLi.replaceChildren(...Array.from(nextLi.childNodes));
      } else {
        existing.appendChild(nextLi);
      }
    }
    return existing;
  }
  existing.replaceWith(next);
  return next;
}

interface StreamBlockCacheEntry {
  sources: string[];
  nodes: HTMLElement[];
}

const streamBlockCache = new WeakMap<HTMLElement, StreamBlockCacheEntry>();

export function clearStreamingMarkdownCache(target: HTMLElement): void {
  streamBlockCache.delete(target);
}

/**
 * Incrementally patches a streaming assistant bubble container:
 * unchanged leading top-level blocks keep their exact DOM element references,
 * and the active trailing block is patched in place when its tag is unchanged.
 */
export function renderStreamingMarkdown(target: HTMLElement, source: string): void {
  const nextSources = splitMarkdownBlocks(source);
  const cached = streamBlockCache.get(target);
  const children = target.childNodes;
  const cacheIntact =
    Boolean(cached) &&
    cached!.nodes.length === children.length &&
    cached!.nodes.every((node, idx) => children[idx] === node);

  target.classList.add("md-body");

  if (!cacheIntact || !cached) {
    const nodes: HTMLElement[] = [];
    const keptSources: string[] = [];
    for (const raw of nextSources) {
      const el = renderMarkdownBlock(raw, 0);
      if (el) {
        nodes.push(el);
        keptSources.push(raw);
      }
    }
    target.replaceChildren(...nodes);
    streamBlockCache.set(target, { sources: keptSources, nodes });
    return;
  }

  let prefix = 0;
  const maxPrefix = Math.min(cached.sources.length, nextSources.length);
  while (prefix < maxPrefix && cached.sources[prefix] === nextSources[prefix]) {
    prefix++;
  }

  if (prefix === cached.sources.length && prefix === nextSources.length) {
    return;
  }

  const nextNodes = cached.nodes.slice(0, prefix);
  const keptSources = cached.sources.slice(0, prefix);

  // Remove stale nodes beyond the incoming block count first
  while (target.childNodes.length > nextSources.length) {
    target.lastChild!.remove();
  }

  for (let idx = prefix; idx < nextSources.length; idx++) {
    const raw = nextSources[idx];
    const rendered = renderMarkdownBlock(raw, 0);
    if (!rendered) continue;
    const existing = target.childNodes[nextNodes.length] as HTMLElement | undefined;
    if (existing) {
      const patched = patchBlockElementInPlace(existing, rendered);
      nextNodes.push(patched);
    } else {
      target.appendChild(rendered);
      nextNodes.push(rendered);
    }
    keptSources.push(raw);
  }

  while (target.childNodes.length > nextNodes.length) {
    target.lastChild!.remove();
  }

  streamBlockCache.set(target, { sources: keptSources, nodes: nextNodes });
}

export function renderSafeMarkdown(target: HTMLElement, source: string, depth = 0): void {
  streamBlockCache.delete(target);
  const fragment = document.createDocumentFragment();
  for (const raw of splitMarkdownBlocks(source)) {
    const el = renderMarkdownBlock(raw, depth);
    if (el) fragment.appendChild(el);
  }
  target.classList.add("md-body");
  target.replaceChildren(fragment);
}
