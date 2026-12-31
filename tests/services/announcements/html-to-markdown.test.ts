/**
 * @fileoverview Tests for the Markdown made from an agency's HTML: that every word arrives once
 * and in order, that nothing in the source can pass for markup, and what becomes of each element.
 * @module tests/services/announcements/html-to-markdown.test
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { htmlToMarkdown, toLinkTarget } from '@/services/announcements/html-to-markdown.js';

/** Markup of the kind an agency's text must never bring back: a tag, or a comment. */
const RAW_HTML = /(?<!\\)<(?!https?:|mailto:)[a-z/!?]/i;

/** Any control character but `\n`, and the separators that some readers take for a line break. */
const ODD_CHARACTER = /[^\P{Cc}\n]|[\p{Zl}\p{Zp}]/u;

type Case = readonly [what: string, html: string, markdown: string];

describe('text that looks like markup', () => {
  it.each<Case>([
    ['a tag', 'a &lt;script&gt;x&lt;/script&gt; b', 'a \\<script>x\\</script> b'],
    ['a tag split by an element', '<span>&lt;</span>script&gt;', '\\<script>'],
    ['a tag split by look-alike emphasis', '<b>&lt;</b>script&gt;', '\\<script>'],
    ['a comment', '&lt;!-- x --&gt;', '\\<!-- x -->'],
    ['an entity', '&amp;lt;b&amp;gt; &amp;#60;', '\\&lt;b\\&gt; \\&#60;'],
    ['an entity split by an element', '&amp;<span>lt;</span>', '\\&lt;'],
    ['a sign that opens nothing', 'a &lt; b, AT&amp;T, 3 &lt;5', 'a < b, AT&T, 3 <5'],
    ['code, where text would go unescaped', '<code>&lt;i&gt; `x`</code>', '\\<i> \\`x\\`'],
  ])('keeps %s as text', (_what, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });

  it.each<Case>([
    ['a script', 'a<script>if (x < y) z()</script> b', 'a b'],
    ['a style sheet', '<style>p { color: red }</style>a', 'a'],
    ['a comment', 'a<!-- <b>x</b> --> b', 'a b'],
    [
      'what Word leaves behind',
      '<!--[if gte mso 9]><xml><w:Zoom>0</w:Zoom></xml><![endif]--><![if !supportLists]>a<![endif]><?xml:namespace prefix = o /><o:p>&nbsp;</o:p>b',
      'a b',
    ],
  ])('leaves out %s', (_what, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });
});

describe('escapes', () => {
  it.each([
    ['1. Apply', '1\\. Apply'],
    ['12) Apply', '12\\) Apply'],
    ['- a', '\\- a'],
    ['+ a', '\\+ a'],
    ['&gt; a', '\\> a'],
    ['# a', '\\# a'],
    ['---', '\\---'],
    ['===', '\\==='],
    ['| --- | :-: |', '\\| --- | :-: |'],
    ['* a', '\\* a'],
    ['```', '\\`\\`\\`'],
    ['[a]: https://x.gov', '\\[a\\]: https://x.gov'],
    ['_a_ ~~b~~', '\\_a\\_ \\~\\~b\\~\\~'],
    ['c:\\a', 'c:\\\\a'],
  ])('escapes %s at the start of a line, first or not', (text, markdown) => {
    expect(htmlToMarkdown(`<p>${text}</p>`)).toBe(markdown);
    expect(htmlToMarkdown(`x<br>${text}`)).toBe(`x  \n${markdown}`);
  });

  it.each([
    'Step 1. Apply',
    'By 2026. It ends - or not + #1 > 0 = x',
    '1.5 hours',
    '-5 degrees',
    '#1 choice',
    '(202) 555-0100',
    'snake_case_name',
    'Full-time | Permanent',
  ])('leaves %s alone', (text) => {
    expect(htmlToMarkdown(text)).toBe(text);
  });

  it('counts emphasis as the start of the line, not the text in it', () => {
    expect(htmlToMarkdown('<b>1.</b> Apply<br><b>- a</b>')).toBe('**1.** Apply  \n**- a**');
  });
});

describe('blanks and line ends', () => {
  it.each<Case>([
    ['between emphasis and text', '<b>one</b><b> </b>two', '**one** two'],
    ['between two emphases', '<b>one</b> <i>two</i>', '**one** *two*'],
    ['at the edges of an emphasis', 'a<b> b </b>c', 'a **b** c'],
    ['at the edges of a link', 'a<a href="https://x.gov/b"> b </a>c', 'a [b](https://x.gov/b) c'],
    ['that is no-break', 'a&nbsp;b&nbsp; c', 'a b c'],
  ])('keeps a blank %s', (_what, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });

  it.each([
    ['U+0085', 0x85],
    ['U+2028', 0x2028],
    ['U+2029', 0x2029],
    ['a carriage return', 0x0d],
    ['a vertical tab', 0x0b],
    ['a form feed', 0x0c],
    ['an escape', 0x1b],
    ['an override of the direction', 0x202e],
    ['the end of one', 0x202c],
    ['a stretch with a direction of its own', 0x2067],
    ['the end of one', 0x2069],
  ])('makes a blank of %s, raw or as a reference', (_what, code) => {
    const raw = String.fromCodePoint(code);
    // As in a browser, a reference to U+0085 is the ellipsis of Windows-1252.
    const referenced = code === 0x85 ? 'a\u{2026}# b' : 'a # b';
    expect(htmlToMarkdown(`a${raw}# b`)).toBe('a # b');
    expect(htmlToMarkdown(`a&#${code};# b`)).toBe(referenced);
    expect(htmlToMarkdown(`<img alt="a${raw}b">`)).toBe('(image: a b)');
  });

  it.each<Case>([
    ['a line for a break', 'a<br>b', 'a  \nb'],
    ['a paragraph for two', 'a<br><br>b', 'a\n\nb'],
    ['one gap for many', '<br>a<br><br><br><br>b<br>', 'a\n\nb'],
    ['a paragraph for each block', '<div>a</div>b<p>c</p><p> </p><p>d</p>', 'a\n\nb\n\nc\n\nd'],
    ['a rule', '<p>a</p><hr><p>b</p>', 'a\n\n---\n\nb'],
    ['the lines of preformatted text', '<pre>a\n  b\r\n\nc</pre>', 'a  \nb\n\nc'],
    ['a quotation', '<blockquote>a<br>b</blockquote>c', '> a  \n> b\n\nc'],
  ])('writes %s', (_what, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });

  it.each([
    '',
    ' \n ',
    '&nbsp;',
    '<p>&nbsp;</p><br>',
    '<b> </b>',
    '<p>&#8238;\u202c</p>',
    '<ul><li></li></ul>',
    '<table></table>',
  ])('is empty when nothing shows: %j', (html) => {
    expect(htmlToMarkdown(html)).toBe('');
  });
});

describe('emphasis', () => {
  it.each<Case>([
    ['each kind', '<b>a</b> <em>b</em> <del>c</del> <u>d</u>', '**a** *b* ~~c~~ d'],
    ['kinds in each other', '<b>a <i>b</i></b> <i><b>c</b> d</i>', '**a *b*** ***c** d*'],
    ['the same kind in itself', '<b><strong>a</strong> b</b>', '**a b**'],
    ['a word written in two elements', '<b>W</b><b>ord</b> <i>a</i><em>b</em>', '**Word** *ab*'],
    ['part of a word', '2026<i>to</i>', '2026*to*'],
    ['each line by itself', '<b>a<br>b<br><br>c</b>', '**a**  \n**b**\n\n**c**'],
    ['the items of a list', '<b>a<ul><li>b</li></ul></b>', '**a**\n\n- **b**'],
    ['nothing but punctuation', 'a<b>.</b> <i>-</i> b', 'a. - b'],
    ['punctuation in a phrase', '<b>a</b><b>:</b>', '**a:**'],
  ])('marks %s', (_what, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });

  // Between punctuation and a letter, Markdown shows the marks as asterisks.
  it.each<Case>([
    ['after it, before a letter', '<b>Note:</b>text', '**Note**:text'],
    ['before it, after a letter', 'text<b>(note)</b>', 'text(**note)**'],
    ['between two emphases', '<b>a.</b><i>b</i>', '**a**.*b*'],
    ['next to a blank', '<b>Note:</b> text <b>(a)</b>', '**Note:** text **(a)**'],
    ['next to other punctuation', '<b>GS(9)</b>, <b>(a)</b>.', '**GS(9)**, **(a)**.'],
    ['behind an escape', 'a<b>\\b</b>', 'a\\\\**b**'],
  ])('puts the marks where they work: punctuation %s', (_what, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });
});

describe('links and images', () => {
  it.each<Case>([
    ['javascript:', '<a href="javascript:alert(1)">a</a>', 'a'],
    ['javascript: broken up', '<a href=" java&#10;script:alert(1)">a</a>', 'a'],
    ['data:', '<a href="data:text/html,x">a</a>', 'a'],
    ['tel:', '<a href="tel:5550100">555-0100</a>', '555-0100'],
    ['a relative address', '<a href="/job/1">a</a>', 'a'],
    ['no address', '<a>a</a> <a href="">b</a>', 'a b'],
  ])('shows only the text of a link to %s', (_what, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });

  it.each<Case>([
    ['a page', '<A HREF=https://x.gov/a>b</A>', '[b](https://x.gov/a)'],
    [
      'an email address',
      '<a href="mailto:hr@x.gov">Mail <b>us</b></a>',
      '[Mail **us**](mailto:hr@x.gov)',
    ],
    [
      'an address with syntax',
      '<a href="https://x.gov/a b(c)|*">d</a>',
      '[d](https://x.gov/a%20b%28c%29%7C%2A)',
    ],
    ['text with syntax', '<a href="https://x.gov/">a]b*</a>', '[a\\]b\\*](https://x.gov/)'],
    [
      'its own address',
      '<a href="https://x.gov/a_b?c&amp;d">https://x.gov/a_b?c&amp;d</a>.',
      '<https://x.gov/a_b?c&d>.',
    ],
    [
      'text with a break and blocks',
      '<a href="https://x.gov/">a<br>b<p>c</p></a>d',
      '[a b c](https://x.gov/) d',
    ],
    [
      'text in two elements',
      '<a href="https://x.gov/">a</a><a href="https://x.gov/">b</a>',
      '[ab](https://x.gov/)',
    ],
    [
      'punctuation, which stays in it',
      'a<a href="https://x.gov/">(b)</a>c',
      'a[(b)](https://x.gov/)c',
    ],
    ['nothing', 'a<a href="https://x.gov/"> </a>b', 'a b'],
    ['text in bold', '<b>a <a href="https://x.gov/">b</a> c</b>', '**a [b](https://x.gov/) c**'],
  ])('writes a link to or around %s', (_what, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });

  it('drops the address of a link in a link, and keeps its text', () => {
    expect(
      htmlToMarkdown('<a href="https://x.gov/1">a <i><a href="https://x.gov/2">b</a></i> c</a>'),
    ).toBe('[a *b* c](https://x.gov/1)');
  });

  it.each<Case>([
    ['on the web', '<img src="https://x.gov/i.png" alt="a]b">', '![a\\]b](https://x.gov/i.png)'],
    [
      'pasted in, as its description',
      'a<img src="data:image/png;base64,AA" alt="*pdf*">b',
      'a (image: \\*pdf\\*) b',
    ],
    [
      'pasted in, whose description is an address',
      'on <img src="data:image/png;base64,AA" alt="https://x.gov/i.png?txt=Close%20Date"> .',
      'on (image: https://x.gov/i.png?txt=Close%20Date) .',
    ],
    [
      'pasted in, without a description',
      'a<img src="data:image/png;base64,AA"> b',
      'a (image with no description) b',
    ],
    [
      'with a blank for a description',
      '<img src="cid:1" alt=" &nbsp;">',
      '(image with no description)',
    ],
    ['without any address', '<b>a <img alt="b"></b>', '**a (image: b)**'],
    ['that is hidden', '<template><img alt="a"></template>', ''],
    [
      'on the web with a blank for a description',
      '<img src="https://x.gov/i.png" alt=" ">',
      '<https://x.gov/i.png>',
    ],
    [
      'without a description, as its address',
      '<img src="https://x.gov/i.png">',
      '<https://x.gov/i.png>',
    ],
    [
      'in a link',
      '<a href="https://x.gov/"><img src="https://x.gov/i.png" alt="a"></a>',
      '[![a](https://x.gov/i.png)](https://x.gov/)',
    ],
  ])('writes an image %s', (_what, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });

  it('writes a long address once, however the text of its link is broken up', () => {
    const address = `https://x.gov/${'a'.repeat(1000)}`;
    const markdown = htmlToMarkdown(
      `<b><a href="${address}">${'x<br><i>y</i><ul><li>z</li></ul>'.repeat(200)}</a></b>`,
    );
    expect(markdown.split(address)).toHaveLength(2);
  });
});

describe('toLinkTarget', () => {
  it.each([
    ['https://x.gov', 'https://x.gov/'],
    ['HTTP://X.gov/a', 'http://x.gov/a'],
    ['mailto:hr@x.gov?subject=a b', 'mailto:hr@x.gov?subject=a%20b'],
    ['https://x.gov/(a)|`*', 'https://x.gov/%28a%29%7C%60%2A'],
    ['https://x.gov/<b>', 'https://x.gov/%3Cb%3E'],
  ])('takes %s', (address, target) => {
    expect(toLinkTarget(address)).toBe(target);
  });

  it.each([
    '',
    'www.x.gov',
    '/job/1',
    'javascript:alert(1)',
    'data:text/html,x',
    'ftp://x.gov/',
    'file:///etc',
  ])('refuses %j', (address) => {
    expect(toLinkTarget(address)).toBeUndefined();
  });
});

describe('headings', () => {
  it.each<Case>([
    ['every level', '<h1>a</h1><h6>b</h6>c', '# a\n\n###### b\n\nc'],
    ['on one line', '<h2>a<br>b<p>c</p></h2>', '## a b c'],
    ['with emphasis', '<h3><b>a</b> b</h3>', '### **a** b'],
    ['with a number, which is no list there', '<h2>1. Duties</h2>', '## 1. Duties'],
    ['with a # at the end, which would be dropped', '<h2>a #</h2><h2>C#</h2>', '## a \\#\n\n## C#'],
    ['but not without text', '<h2> </h2>a', 'a'],
    ['but not in a table cell', '<table><tr><td><h2>a</h2>b</td></tr></table>', '| a b |\n| --- |'],
  ])('writes headings %s', (_what, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });
});

describe('lists', () => {
  it('nests lists of both kinds, with text on both sides', () => {
    expect(
      htmlToMarkdown(
        '<p>a</p><ul><li>b<ol><li>c</li><li>d<br>e<p>f</p></li></ol>g</li><li>h</li></ul>i',
      ),
    ).toBe('a\n\n- b\n  1. c\n  2. d  \n     e\n\n     f\n\n  g\n- h\n\ni');
  });

  it('indents by the width of the marker', () => {
    expect(htmlToMarkdown('<ol start="9"><li>a<br>b</li><li>c<ul><li>d</li></ul></li></ol>')).toBe(
      '9. a  \n   b\n10. c\n    - d',
    );
  });

  it.each([
    ['4', '4. a\n5. b'],
    ['0', '0. a\n1. b'],
    ['-2', '1. a\n2. b'],
    ['x', '1. a\n2. b'],
    ['1234567890', '1. a\n2. b'],
  ])('starts at start="%s" when Markdown can', (start, markdown) => {
    expect(htmlToMarkdown(`<ol start="${start}"><li>a</li><li>b</li></ol>`)).toBe(markdown);
  });

  it.each<Case>([
    ['two lists in a row', '<ol><li>a</li></ol><ul><li>b</li></ul>', '1. a\n\n- b'],
    [
      'a list in an item that counts from elsewhere',
      '<ul><li>a<ol start="3"><li>b</li></ol></li></ul>',
      '- a\n\n  3. b',
    ],
    [
      'items that hold only a list',
      '<ul><li>a</li><li><ul><li>b</li><li>c</li></ul></li></ul>',
      '- a\n- b\n- c',
    ],
    [
      'an empty item, which still counts',
      '<ol><li>a</li><li> </li><li>b</li></ol>c',
      '1. a\n3. b\n\nc',
    ],
    ['items of paragraphs', '<ul><li><p>a</p></li><li><p>b</p></li></ul>', '- a\n- b'],
    ['items without a list', '<li>a</li><li>b</li>', '- a\n- b'],
    ['a number typed into an item', '<ul><li>1. a</li></ul>', '- 1\\. a'],
    [
      'a quotation in an item',
      '<ul><li><blockquote>a<br>b</blockquote></li></ul>',
      '- > a  \n  > b',
    ],
    [
      'a table in an item',
      '<ul><li><table><tr><td>a</td></tr></table></li></ul>',
      '- | a |\n  | --- |',
    ],
  ])('writes %s', (_what, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });
});

describe('tables', () => {
  it('puts the caption and stray text above, and what a cell holds on its line', () => {
    expect(
      htmlToMarkdown(
        '<table><caption>Pay</caption>stray<thead><tr><th>Grade</th><th>A | B</th></tr></thead><tbody><tr><td>GS-7<br>GS-8</td><td><p>One</p><p>Two</p><ul><li>c</li><li>d</li></ul></td></tr></tbody></table>after',
      ),
    ).toBe(
      'Pay\n\nstray\n\n| Grade | A \\| B |\n| --- | --- |\n| GS-7 GS-8 | One Two - c - d |\n\nafter',
    );
  });

  it.each<Case>([
    [
      'a head as wide as the widest row',
      '<table><tr><td>a</td></tr><tr><td>b</td><td>c</td></tr></table>',
      '| a |  |\n| --- | --- |\n| b | c |',
    ],
    [
      'an empty cell, but no empty row',
      '<table><tr><td>a</td><td>b</td></tr><tr><td> </td><td></td></tr><tr><td></td><td>c</td></tr></table>',
      '| a | b |\n| --- | --- |\n|  | c |',
    ],
    [
      'cells whose end tags are left out',
      '<table><tr><td>a<td>b<tr><td>c<td>d</table>',
      '| a | b |\n| --- | --- |\n| c | d |',
    ],
    ['cells without a row', '<table><td>a</td><td>b</td></table>', '| a | b |\n| --- | --- |'],
    ['a backslash before a |', '<table><tr><td>a\\|b</td></tr></table>', '| a\\\\\\|b |\n| --- |'],
    [
      'a table in a cell, as its text',
      '<table><tr><td><table><tr><td>a</td><td>b</td></tr></table></td><td>c</td></tr></table>',
      '| a b | c |\n| --- | --- |',
    ],
    [
      'bold in a cell, closed there',
      '<table><tr><td><b>a</td><td>b</td></tr></table>',
      '| **a** | b |\n| --- | --- |',
    ],
    ['a table in a heading in a table, once', '<table><h2><table>a<td>', '## a'],
    ['cells without a table, as blocks', '<td>a</td><td>b</td>', 'a\n\nb'],
  ])('writes %s', (_what, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });
});

describe('broken and hostile markup', () => {
  it.each<Case>([
    ['tags left open', '<p>a <b>b <a href="https://x.gov/">c', 'a **b [c](https://x.gov/)**'],
    ['paragraphs left open', '<p class=x>a<p class=x>b', 'a\n\nb'],
    ['end tags in the wrong order', '<b>a <i>b</b> c</i>', '**a *b*** c'],
    ['end tags of nothing', '</b>a</div>b</p></li>c', 'ab\n\nc'],
    ['a tag cut off in a heading', '<h2>a <b class="x', '## a'],
    ['a tag cut off in a table', '<table><tr><td>a</td></tr><b class="x', '| a |\n| --- |'],
    ['a comment cut off at the end', 'a <!-- b <i>c</i>', 'a'],
  ])('reads %s', (_what, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });

  it('starts over where elements are nested too deep, and loses no text', () => {
    const words = Array.from({ length: 350 }, (_, index) => `w${index}`);
    const markdown = htmlToMarkdown(words.map((word) => `<div>${word}`).join(''));
    expect(markdown.split('\n\n')).toEqual(words);
  });

  it.each([
    ['bold', '<b>', 'x', '**x**'],
    ['blocks', '<div>', 'x', 'x'],
    ['lists', '<ul>', 'x', 'x'],
    ['signs', '<', '', undefined],
    ['comments', '<!--', '', ''],
  ])('gets through 100 KB of open %s', (_what, tag, text, markdown) => {
    const html = tag.repeat(100_000 / tag.length) + text;
    expect(htmlToMarkdown(html)).toBe(markdown ?? html);
  });

  it('keeps the output in proportion to deeply nested input', () => {
    const html = '<blockquote><ul><li>x'.repeat(5000);
    expect(htmlToMarkdown(html).length).toBeLessThan(html.length * 10);
  });
});

describe('any markup', () => {
  const TAGS = 'b i s u span a div p br h2 ul ol li table tr td blockquote pre code'.split(' ');
  const SIGNS = '&lt; &gt; &amp; lt; # - 1. * _ ` | [ ] ( ) \\ ~ = + ! / : &#8232; &#133; <!-- -->';
  const tag = fc.constantFrom(...TAGS);
  const markup = fc.array(
    fc.oneof(
      { weight: 4, arbitrary: tag.map((name) => `<${name} href="https://x.gov/" start="2">`) },
      { weight: 3, arbitrary: tag.map((name) => `</${name}>`) },
      {
        weight: 4,
        arbitrary: fc.constantFrom(...SIGNS.split(' '), ' ', '\n', '\r', 'script', 'b>'),
      },
    ),
    { maxLength: 40 },
  );

  it('never becomes raw HTML or an odd character', async () => {
    await fc.assert(
      fc.property(markup, (parts) => {
        const markdown = htmlToMarkdown(parts.join(''));
        expect(markdown).not.toMatch(RAW_HTML);
        expect(markdown).not.toMatch(ODD_CHARACTER);
      }),
      { numRuns: 2000, seed: 1 },
    );
  });

  it('keeps every word whole, once', async () => {
    await fc.assert(
      fc.property(markup, (parts) => {
        // A comment that is never closed hides the words behind it, as it should.
        const open = parts.filter((part) => part !== '<!--' && part !== '-->');
        const words = open.map((_, index) => `word${index}x`);
        const html = open.map((part, index) => `${part} ${words[index]} `).join('');
        // Text beside the cells of a table goes above it, so only the order may differ.
        expect(
          htmlToMarkdown(html)
            .match(/word\d+x/g)
            ?.sort() ?? [],
        ).toEqual(words.sort());
      }),
      { numRuns: 2000, seed: 1 },
    );
  });
});
