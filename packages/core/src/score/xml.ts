/**
 * Lector y escritor de XML mínimo, suficiente para MusicXML. Funciona igual en el navegador y en
 * Node (los tests), sin depender de DOMParser.
 */

export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  /** Texto directo del elemento (sin el de sus hijos). */
  text: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e] ?? m;
  });
}

function encode(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Devuelve el elemento raíz. Lanza un error si el documento no está bien formado. */
export function parseXml(source: string): XmlNode {
  const root: XmlNode = { name: '#document', attrs: {}, children: [], text: '' };
  const stack: XmlNode[] = [root];
  let i = 0;
  const n = source.length;
  while (i < n) {
    const lt = source.indexOf('<', i);
    if (lt < 0) break;
    if (lt > i) {
      const top = stack[stack.length - 1]!;
      top.text += decode(source.slice(i, lt));
    }
    if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt + 4);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (source.startsWith('<![CDATA[', lt)) {
      const end = source.indexOf(']]>', lt + 9);
      stack[stack.length - 1]!.text += source.slice(lt + 9, end < 0 ? n : end);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (source.startsWith('<?', lt)) {
      const end = source.indexOf('?>', lt + 2);
      i = end < 0 ? n : end + 2;
      continue;
    }
    if (source.startsWith('<!', lt)) {
      // DOCTYPE (puede llevar un subconjunto interno entre corchetes).
      let depth = 0;
      let j = lt + 2;
      for (; j < n; j++) {
        const c = source[j];
        if (c === '[') depth++;
        else if (c === ']') depth--;
        else if (c === '>' && depth <= 0) break;
      }
      i = j + 1;
      continue;
    }
    const gt = findTagEnd(source, lt + 1);
    if (gt < 0) throw new Error('XML mal formado: etiqueta sin cerrar.');
    const raw = source.slice(lt + 1, gt);
    i = gt + 1;
    if (raw[0] === '/') {
      const name = raw.slice(1).trim();
      const top = stack.pop();
      if (!top || top.name !== name) throw new Error(`XML mal formado: </${name}> inesperado.`);
      continue;
    }
    const selfClosing = raw.endsWith('/');
    const body = selfClosing ? raw.slice(0, -1) : raw;
    const nameEnd = body.search(/[\s]/);
    const name = nameEnd < 0 ? body : body.slice(0, nameEnd);
    const attrs: Record<string, string> = {};
    const attrRe = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
    let m: RegExpExecArray | null;
    const rest = nameEnd < 0 ? '' : body.slice(nameEnd);
    while ((m = attrRe.exec(rest))) attrs[m[1]!] = decode(m[3] ?? m[4] ?? '');
    const node: XmlNode = { name, attrs, children: [], text: '' };
    stack[stack.length - 1]!.children.push(node);
    if (!selfClosing) stack.push(node);
  }
  if (stack.length !== 1) throw new Error('XML mal formado: faltan etiquetas de cierre.');
  const element = root.children[0];
  if (!element) throw new Error('XML vacío.');
  return element;
}

function findTagEnd(s: string, from: number): number {
  let quote: string | null = null;
  for (let j = from; j < s.length; j++) {
    const c = s[j];
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '>') return j;
  }
  return -1;
}

export function serializeXml(node: XmlNode, declaration = true): string {
  const out: string[] = [];
  if (declaration) out.push('<?xml version="1.0" encoding="UTF-8"?>\n');
  const write = (x: XmlNode) => {
    const attrs = Object.entries(x.attrs)
      .map(([k, v]) => ` ${k}="${encode(v)}"`)
      .join('');
    const text = x.text.trim();
    if (!x.children.length && !text) {
      out.push(`<${x.name}${attrs}/>`);
      return;
    }
    out.push(`<${x.name}${attrs}>`);
    if (text) out.push(encode(text));
    for (const c of x.children) write(c);
    out.push(`</${x.name}>`);
  };
  write(node);
  return out.join('');
}

/** Primer hijo con ese nombre. */
export const child = (node: XmlNode | undefined, name: string): XmlNode | undefined => node?.children.find((c) => c.name === name);
/** Todos los hijos con ese nombre. */
export const childrenOf = (node: XmlNode | undefined, name: string): XmlNode[] => node?.children.filter((c) => c.name === name) ?? [];
/** Texto de un hijo, recortado. */
export const textOf = (node: XmlNode | undefined, name: string): string | undefined => {
  const c = child(node, name);
  return c ? c.text.trim() : undefined;
};
