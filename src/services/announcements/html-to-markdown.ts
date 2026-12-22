/**
 * @fileoverview The HTML agencies write, as Markdown. A tag that the source shows as text stays
 * text, a link leads to the web or an email address, and lines end in `\n` and nothing else, so
 * that a caller can quote the result line by line.
 *
 * The parser reports tags and text in the order they come. The writer gathers one line, then
 * escapes and writes it. All text takes that one way out, and nothing recurses.
 * @module services/announcements/html-to-markdown
 */

import { Parser } from 'htmlparser2';

/** Emphasis, or a link or image with its address. */
interface Mark {
  readonly close: string;
  readonly open: string;
  readonly target?: string;
}

/** Part of a line, under the same marks from end to end. */
interface Piece {
  readonly marks: readonly Mark[];
  text: string;
}

interface List {
  /** Whether a blank line goes before the next item. */
  apart: boolean;
  /** The number of the next item. A bulleted list has none. */
  number: number | undefined;
  readonly prefix: string;
}

/** What an open element means for the text in it. */
interface Place {
  readonly depth: number;
  /** Whether all of it goes on one line, so that a break is a space. */
  readonly flat?: boolean;
  readonly hidden?: boolean;
  readonly list: List;
  readonly marks: readonly Mark[];
  readonly outer?: Place;
  /** What every line starts with. */
  readonly prefix: string;
  readonly preformatted?: boolean;
  /** The table that its cells belong to. */
  readonly rows?: string[][] | undefined;
  readonly tag: string;
}

const BLOCKS: ReadonlySet<string> = new Set(
  `address article aside blockquote body caption center dd details div dl dt fieldset figcaption
  figure footer form h1 h2 h3 h4 h5 h6 header hr legend li main menu nav ol p pre section summary
  table tbody td tfoot th thead tr ul`.split(/\s+/),
);

const HEADING = /^h[1-6]$/;

/** Elements whose content a browser doesn't show. */
const HIDDEN: ReadonlySet<string> = new Set('head iframe script style template title'.split(' '));

const EMPHASIS: ReadonlyMap<string, string> = new Map(
  Object.entries({ b: '**', strong: '**', i: '*', em: '*', s: '~~', strike: '~~', del: '~~' }),
);

const LINK_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:', 'mailto:']);

/** Real announcements reach 17. The parser's time grows with the square of the depth. */
const MAX_DEPTH = 100;

const BLANK_LINE = '\n\n';
const LINE_BREAK = '  \n';

/** Blanks, control characters, and the separators that some readers take for a line break. */
const BLANKS = /[\s\p{Cc}]+/gu;
const VISIBLE = /[^\s\p{Cc}]/u;

const WORD = /[\p{L}\p{M}\p{N}]/u;

/** Text with a word in it, parted before the first letter or digit and after the last. */
const AROUND_WORDS = /^([^\p{L}\p{M}\p{N}]*)(?=[\p{L}\p{M}\p{N}])(.*[\p{L}\p{M}\p{N}])(.*)$/u;

/** Characters that are syntax anywhere in a line. */
const INLINE_SYNTAX =
  /[\\`*~[\]]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])|<(?=[a-z/!?])|&(?=#?\w+;)/giu;

/** What starts a list item, quote, or heading, and a line that would underline or rule off the one above. */
const LINE_START_SYNTAX =
  /^(?:(\d{1,9})(?=[.)](?: |$))|(?=[+-] |>|#{1,6}(?: |$)|[+|:=-][ |:=-]*$))/;

/** Converts a fragment of HTML. The result is empty when the HTML shows nothing. */
export function htmlToMarkdown(html: string): string {
  const writer = new MarkdownWriter();
  let rest = html;
  while (rest !== '') {
    let next = rest.length;
    const parser = new Parser({
      onopentag: (tag, attributes) => {
        if (writer.open(tag, attributes) < MAX_DEPTH) return;
        // What follows is read as if everything were closed here.
        parser.pause();
        next = parser.endIndex + 1;
      },
      ontext: (text) => writer.text(text),
      onclosetag: (tag) => writer.close(tag),
    });
    parser.end(rest);
    writer.closeAll();
    rest = rest.slice(next);
  }
  return writer.finish();
}

/**
 * The address as a Markdown link destination, or `undefined` unless it is a complete web or
 * email address.
 */
export function toLinkTarget(address: string): string | undefined {
  const url = URL.parse(address);
  return url && LINK_PROTOCOLS.has(url.protocol) ? withoutSyntax(url.href) : undefined;
}

/** The address with every character that would end it, or mean something in Markdown, percent-encoded. */
function withoutSyntax(address: string): string {
  return address.replace(
    /[\s<>()\\|*`]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`,
  );
}

class MarkdownWriter {
  #written = '';
  /** What goes between the last line and the next. */
  #gap = BLANK_LINE;
  /** The list item whose marker waits for the first text in it. */
  #item: { readonly list: List; readonly start: string } | undefined;
  readonly #line: Piece[] = [];
  #place: Place = {
    depth: 0,
    list: { apart: true, number: undefined, prefix: '' },
    marks: [],
    prefix: '',
    tag: '',
  };

  /** Returns how many elements are open now. */
  open(tag: string, attributes: Record<string, string>): number {
    if (BLOCKS.has(tag)) this.#endLine();
    const outer = this.#place;
    const depth = outer.depth + 1;
    this.#place = { ...outer, ...this.#enter(tag, attributes), depth, outer, tag };
    return depth;
  }

  text(text: string): void {
    const lines = this.#place.preformatted ? text.split(/\r\n?|\n/) : [text];
    for (const [index, line] of lines.entries()) {
      if (index > 0) this.#endLine(LINE_BREAK);
      this.#add(line);
    }
  }

  close(tag: string): void {
    const { outer, rows, tag: open } = this.#place;
    // A tag that the end of the text cuts off is closed without having been opened.
    if (!outer || tag !== open) return;
    if (outer.rows && (tag === 'td' || tag === 'th')) {
      outer.rows.at(-1)?.push(this.#takeLine().replaceAll('|', '\\|'));
    } else if (HEADING.test(tag) && !outer.flat) {
      // A `#` that stands alone at the end of a heading would be dropped.
      const title = this.#takeLine().replace(/(?<= )#+$/, '\\$&');
      if (title !== '') this.#write(`${'#'.repeat(Number(tag[1]))} ${title}`);
    } else if (BLOCKS.has(tag)) {
      this.#endLine();
      if (tag === 'table' && rows) this.#writeTable(rows);
      if (tag === 'li' && !outer.flat) this.#item = undefined;
    }
    this.#place = outer;
  }

  closeAll(): void {
    while (this.#place.outer) this.close(this.#place.tag);
  }

  finish(): string {
    this.#endLine();
    return this.#written.trim();
  }

  /** Writes what the element itself shows, and returns what it changes for the text in it. */
  #enter(tag: string, { alt, href, src, start }: Record<string, string>): Partial<Place> {
    const { flat, list, marks, prefix, rows } = this.#place;
    const emphasis = EMPHASIS.get(tag);
    if (emphasis !== undefined && !marks.some(({ close }) => close === emphasis)) {
      return { marks: [...marks, { open: emphasis, close: emphasis }] };
    }
    if (HEADING.test(tag)) return { flat: true };
    if (HIDDEN.has(tag)) return { hidden: true };
    switch (tag) {
      case 'a': {
        const target = toLinkTarget(href ?? '');
        // Markdown has no link in a link.
        if (target === undefined || marks.some((mark) => mark.target)) return {};
        return { flat: true, marks: [...marks, { open: '[', close: `](${target})`, target }] };
      }
      case 'blockquote':
        return { prefix: `${prefix}> ` };
      case 'br':
        this.#endLine(LINE_BREAK);
        return {};
      case 'hr':
        if (!flat) this.#write('---');
        return {};
      case 'img': {
        const target = toLinkTarget(src ?? '');
        const description = alt !== undefined && VISIBLE.test(alt) ? alt.trim() : undefined;
        if (target === undefined) {
          // Pasted into the HTML, for example. What it shows is lost, and the reader has to know.
          const shown =
            description === undefined ? 'image with no description' : `image: ${description}`;
          this.#add(` (${shown}) `);
        } else {
          const mark = { open: '![', close: `](${target})`, target };
          this.#add(description ?? target, [...marks, mark]);
        }
        return {};
      }
      case 'li': {
        const marker = list.number === undefined ? '- ' : `${list.number++}. `;
        if (flat) this.#add(marker);
        else this.#item = { list, start: list.prefix + marker };
        return { prefix: list.prefix + ' '.repeat(marker.length) };
      }
      case 'ol':
      case 'ul': {
        // Markdown takes nine digits at most.
        const first = /^\d{1,8}$/.test(start ?? '') ? Number(start) : 1;
        const number = tag === 'ol' ? first : undefined;
        // An item that starts with a list would show as two markers on one line, so the list takes its place.
        if (this.#item) return { list: { ...this.#item.list, number } };
        // Right under the text of an item, only a bullet or a 1 starts a list.
        return { list: { apart: prefix === '' || (number ?? 1) !== 1, number, prefix } };
      }
      case 'pre':
        return { preformatted: true };
      case 'table':
        return { rows: flat ? undefined : [[]] };
      case 'td':
      case 'th':
        return rows ? { flat: true, rows: undefined } : {};
      case 'tr':
        rows?.push([]);
    }
    return {};
  }

  /** Adds to the line. What looks the same is one piece, however many elements it was written in. */
  #add(text: string, marks = this.#place.marks): void {
    const last = this.#line.at(-1);
    const isBlank = !VISIBLE.test(text);
    if (this.#place.hidden || (isBlank && !last)) return;
    // Punctuation alone takes the look of what is before it. Emphasis of its own would show as marks.
    const isBare = !WORD.test(text) && !marks.some((mark) => mark.target);
    const own = isBare ? marks.slice(0, countShared(marks, last?.marks ?? [])) : marks;
    const looksTheSame =
      last?.marks.length === own.length && countShared(own, last.marks) === own.length;
    if (last && (isBlank || looksTheSame)) last.text += text;
    else this.#line.push({ marks: own, text });
  }

  /** Ends the line, as a block does before and after it. A line that is empty already leaves a gap. */
  #endLine(gap = BLANK_LINE): void {
    if (this.#place.flat) {
      this.#add(' ');
      return;
    }
    const line = this.#takeLine();
    if (line !== '') this.#write(line.replace(LINE_START_SYNTAX, '$1\\'));
    this.#gap = line === '' ? BLANK_LINE : gap;
  }

  #takeLine(): string {
    return toMarkdown(this.#line.splice(0));
  }

  #write(line: string): void {
    const { list, start = '' } = this.#item ?? {};
    const gap = list && !list.apart ? '\n' : this.#gap;
    this.#written += gap + start + this.#place.prefix.slice(start.length) + line;
    if (list) list.apart = false;
    this.#item = undefined;
    this.#gap = BLANK_LINE;
  }

  /** The first row is the head, which has to be as wide as the widest. The others may be shorter. */
  #writeTable(rows: readonly string[][]): void {
    const [head, ...body] = rows.filter((cells) => cells.some((cell) => cell !== ''));
    if (!head) return;
    const width = body.reduce((widest, cells) => Math.max(widest, cells.length), head.length);
    const columns = Array.from({ length: width }, (_, index) => head[index] ?? '');
    const lines = [columns, columns.map(() => '---'), ...body].map(
      (row) => `| ${row.join(' | ')} |`,
    );
    this.#write(lines.join(`\n${this.#place.prefix}`));
  }
}

/** The pieces of a line, escaped, with their marks around them. */
function toMarkdown(line: readonly Piece[]): string {
  let markdown = '';
  let open: readonly Mark[] = [];
  /** Punctuation that ends the piece before, which goes inside or outside its marks. */
  let held = '';
  let isAfterWord = false;
  let isAfterBlank = false;
  // The piece at the end closes what is still open.
  for (const piece of [...line, { marks: [], text: '' }]) {
    const text = piece.text.replace(BLANKS, ' ');
    const target = piece.marks.find((mark) => mark.target)?.target;
    // A link that shows its own address needs it only once.
    const isAddress = target !== undefined && toLinkTarget(text) === target;
    const marks = isAddress ? [] : piece.marks;
    const escaped = isAddress
      ? `<${withoutSyntax(text.trim())}>`
      : text.trim().replace(INLINE_SYNTAX, '\\$&');
    const parts = target === undefined ? AROUND_WORDS.exec(escaped) : null;
    const [, lead = '', words = escaped, tail = ''] = parts ?? [];

    const shared = countShared(open, marks);
    const closing = open.slice(shared).reduce((after, mark) => mark.close + after, '');
    const opening = marks.slice(shared).reduce((before, mark) => before + mark.open, '');
    // Emphasis between punctuation and a letter shows as marks: `**Note:**text`, `text**(note)**`.
    const isApart = isAfterBlank || text.startsWith(' ');
    markdown += parts && !lead && !isApart ? closing + held : held + closing;
    if (isApart) markdown += ' ';
    markdown += (isAfterWord && !isApart ? lead + opening : opening + lead) + words;

    open = marks;
    held = tail;
    isAfterWord = parts !== null && tail === '';
    isAfterBlank = text.endsWith(' ');
  }
  return markdown.trim();
}

/** How many marks two pieces have in common, from the outermost in. */
function countShared(one: readonly Mark[], other: readonly Mark[]): number {
  const index = one.findIndex((mark, depth) => mark.close !== other[depth]?.close);
  return index === -1 ? one.length : index;
}
