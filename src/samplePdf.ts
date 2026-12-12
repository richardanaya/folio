/**
 * Generates a real, cleanly typeset multi-page PDF 1.4 document in memory
 * with embedded bookmarks (Outlines) so visitors can experience the reader,
 * two-page spreads, fullscreen, and WebXR immediately without needing a file.
 */

interface SamplePageContent {
  chapter?: string;
  title?: string;
  subtitle?: string;
  epigraph?: string;
  paragraphs: string[];
  footerNote?: string;
  isCover?: boolean;
}

const SAMPLE_PAGES: SamplePageContent[] = [
  {
    isCover: true,
    chapter: 'A SHORT MONOGRAPH',
    title: 'On Quiet Reading',
    subtitle: 'Notes on Light, Paper, Proportion, and Spatial Calm',
    epigraph:
      'A room without noise, a page without clutter, and the unhurried turning of a leaf.',
    paragraphs: [],
    footerNote: 'FOLIO EDITION  ·  PRESS SPACE OR RIGHT ARROW TO BEGIN',
  },
  {
    chapter: 'I.  THE SANCTUARY OF THE PAGE',
    title: 'Why Margins Matter',
    paragraphs: [
      'A page is not merely a container for ink; it is an architectural space for thought. When margins are generous and the surrounding frame grows quiet, the eye settles naturally into rhythm rather than scanning defensively for the next interruption.',
      'Classical bookmakers understood that empty space is never wasted. The white border around a block of prose acts as a threshold—separating the restless periphery of the room from the calm interior of a sentence.',
      'On glass screens, we too often crowd the page with toolbars, badges, and metallic chrome. Yet the finest reading interface is one that dissolves the moment you begin to read, returning only at the slightest gesture of your hand.',
      'In fullscreen mode, every unnecessary boundary vanishes. What remains is light, typography, and proportion—held gently in balance.',
    ],
  },
  {
    chapter: 'II.  LIGHT AND PAPER',
    title: 'The Warmth of Reflected Tone',
    paragraphs: [
      'Paper never glows with cold blue brilliance; it reflects the warmth of a lamp or afternoon window. Softening harsh contrast into warm obsidian, parchment, or ivory relieves the quiet fatigue that accumulates over long chapters.',
      'Try opening the Atmosphere panel in the top bar—or pressing T—to shift between Nocturne, Sepia, and Ivory rooms, or to apply a Warm Paper or Midnight Ink finish directly to the sheet.',
      'When reading late at night, Midnight Ink transforms bright white scans into gentle charcoal paper with warm cream lettering, preserving diagrams and layout while keeping the room tranquil.',
      'True comfort in reading is rarely loud. You notice it an hour later, when your eyes still feel unhurried and clear.',
    ],
  },
  {
    chapter: 'III.  THE TWO-PAGE SPREAD',
    title: 'Symmetry of the Open Book',
    paragraphs: [
      'For five centuries, readers have held two pages side by side. A spread turns reading from a single vertical scroll into a landscape: the left leaf anchors what you have just understood, while the right leaf invites you forward.',
      'Press S at any moment to alternate between a focused Single Page and an open Book Spread with an optional solo cover sheet.',
      'Notice how the subtle crease down the center gutter gives the eye an unmistakable landmark. Turning a pair of pages feels deliberate, rhythmic, and tactile—never lost inside an endless scrollbar.',
      'You can navigate effortlessly with Arrow keys, Space, swipe gestures, mouse wheel, or simply by clicking the quiet margins on either side of the folio.',
    ],
  },
  {
    chapter: 'IV.  READING IN SPACE',
    title: 'The WebXR Pavilion',
    paragraphs: [
      'Spatial computing offers something unexpected to literature: the freedom to hang a crisp, full-scale folio anywhere in quiet space—tilted to your posture, gently curved around your field of view, and free from the edges of a monitor.',
      'Press X—or choose Spatial XR in the top bar—to enter the three-dimensional reading sanctuary. On a WebXR headset such as Meta Quest, Apple Vision Pro, or Android XR, you can step directly into Immersive VR or Passthrough AR.',
      'Inside the headset, point with either controller or hand pinch to turn pages, flick the thumbstick left or right to flip effortlessly, push up or down to float the page closer, or squeeze the grip to recenter the folio in front of your gaze.',
      'Even on a desktop screen without a headset, the 3D Spatial Preview lets you orbit, curve, and inspect your document floating in calm nocturnal light.',
    ],
  },
  {
    chapter: 'V.  COLOPHON',
    title: 'Crafted for Pleasure',
    paragraphs: [
      'Every PDF you open here remains entirely private on your own device—rendered locally in your browser with zero uploads, zero tracking, and crisp high-DPI clarity.',
      'Drag and drop any book, paper, score, comic, or manuscript anywhere onto the window to begin reading. Your last page is quietly remembered for when you return.',
      'Keyboard Essentials:  Arrow keys or Space to turn pages  ·  F for Fullscreen  ·  S for Book Spread  ·  G for Page Grid & Contents  ·  T for Paper & Room Theme  ·  X for WebXR Spatial Mode  ·  ? for all shortcuts.',
    ],
    footerNote: 'END OF SAMPLE MONOGRAPH  ·  DROP ANY PDF TO CONTINUE',
  },
];

function escapePdfText(text: string): string {
  // Use genuine WinAnsi octal codes for em-dash (\227), en-dash (\226), middle dot (\267)
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const code = text.charCodeAt(i);
    if (ch === '\\' || ch === '(' || ch === ')') {
      out += '\\' + ch;
    } else if (ch === '—') {
      out += '\\227';
    } else if (ch === '–') {
      out += '\\226';
    } else if (ch === '·') {
      out += '\\267';
    } else if (ch === '“') {
      out += '\\223';
    } else if (ch === '”') {
      out += '\\224';
    } else if (ch === '‘') {
      out += '\\221';
    } else if (ch === '’') {
      out += '\\222';
    } else if (code >= 32 && code <= 126) {
      out += ch;
    } else {
      out += ' ';
    }
  }
  return out;
}

function wrapText(text: string, maxChars: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxChars) {
      current += ' ' + word;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function buildPageStream(page: SamplePageContent, pageIndex: number, totalPages: number): string {
  const W = 595; // A4 width in pt
  const H = 842; // A4 height in pt
  const cmds: string[] = [];

  // Warm ivory paper background
  cmds.push('0.985 0.976 0.955 rg');
  cmds.push(`0 0 ${W} ${H} re f`);

  // Subtle decorative inner border frame
  cmds.push('0.84 0.80 0.74 RG');
  cmds.push('0.6 w');
  cmds.push(`44 44 ${W - 88} ${H - 88} re S`);

  if (page.isCover) {
    // Inner fine hairline frame on cover
    cmds.push('0.89 0.85 0.80 RG');
    cmds.push('0.4 w');
    cmds.push(`52 52 ${W - 104} ${H - 104} re S`);

    // Ornamental diamond mark at top center
    const cx = W / 2;
    const cy = 620;
    cmds.push('0.62 0.51 0.36 RG');
    cmds.push('0.8 w');
    cmds.push(`${cx} ${cy + 12} m ${cx + 12} ${cy} l ${cx} ${cy - 12} l ${cx - 12} ${cy} l h S`);
    cmds.push(`${cx - 64} ${cy} m ${cx - 22} ${cy} l S`);
    cmds.push(`${cx + 22} ${cy} m ${cx + 64} ${cy} l S`);

    // Chapter label (centered precisely around x = 297.5)
    const chapText = page.chapter || '';
    const chapX = Math.round((W - chapText.length * 6.2) / 2);
    cmds.push('0.52 0.45 0.38 rg');
    cmds.push(`BT /F3 10 Tf ${chapX} 545 Td (${escapePdfText(chapText)}) Tj ET`);

    // Main title (centered)
    const titleText = page.title || '';
    const titleX = Math.round((W - titleText.length * 18.2) / 2);
    cmds.push('0.14 0.12 0.11 rg');
    cmds.push(`BT /F1 40 Tf ${titleX} 485 Td (${escapePdfText(titleText)}) Tj ET`);

    // Subtitle (centered)
    const subText = page.subtitle || '';
    const subX = Math.round((W - subText.length * 6.5) / 2);
    cmds.push('0.35 0.31 0.27 rg');
    cmds.push(`BT /F2 15 Tf ${subX} 446 Td (${escapePdfText(subText)}) Tj ET`);

    // Divider rule
    cmds.push('0.75 0.68 0.58 RG');
    cmds.push('0.7 w');
    cmds.push(`220 412 m 375 412 l S`);

    // Epigraph wrapped
    if (page.epigraph) {
      const epLines = wrapText(page.epigraph, 46);
      cmds.push('0.42 0.38 0.34 rg');
      let y = 368;
      for (const line of epLines) {
        const estWidth = line.length * 5.6;
        const x = Math.max(96, Math.round((W - estWidth) / 2));
        cmds.push(`BT /F2 12.5 Tf ${x} ${y} Td (${escapePdfText(line)}) Tj ET`);
        y -= 20;
      }
    }

    // Footer colophon
    if (page.footerNote) {
      cmds.push('0.55 0.49 0.43 rg');
      cmds.push(`BT /F3 8.5 Tf 168 92 Td (${escapePdfText(page.footerNote)}) Tj ET`);
    }
  } else {
    const leftMargin = 84;
    let y = 735;

    // Running header
    cmds.push('0.56 0.50 0.44 rg');
    cmds.push(`BT /F3 8.5 Tf ${leftMargin} ${y} Td (${escapePdfText(page.chapter || '')}) Tj ET`);

    // Delicate rule under header
    y -= 14;
    cmds.push('0.84 0.80 0.74 RG');
    cmds.push('0.5 w');
    cmds.push(`${leftMargin} ${y} m ${W - leftMargin} ${y} l S`);

    // Section title
    y -= 48;
    cmds.push('0.14 0.12 0.11 rg');
    cmds.push(`BT /F1 26 Tf ${leftMargin} ${y} Td (${escapePdfText(page.title || '')}) Tj ET`);

    // Paragraphs
    y -= 42;
    cmds.push('0.20 0.18 0.16 rg');
    for (const para of page.paragraphs) {
      const lines = wrapText(para, 66);
      for (const line of lines) {
        cmds.push(`BT /F1 12.5 Tf ${leftMargin} ${y} Td (${escapePdfText(line)}) Tj ET`);
        y -= 21;
      }
      y -= 16;
    }

    // Optional footer note
    if (page.footerNote) {
      cmds.push('0.55 0.49 0.43 rg');
      cmds.push(`BT /F3 8.5 Tf ${leftMargin} 118 Td (${escapePdfText(page.footerNote)}) Tj ET`);
    }

    // Folio page number centered at bottom
    const numStr = `${pageIndex + 1}  /  ${totalPages}`;
    cmds.push('0.52 0.47 0.41 rg');
    cmds.push(`BT /F2 10.5 Tf 282 72 Td (${escapePdfText(numStr)}) Tj ET`);
  }

  return cmds.join('\n') + '\n';
}

export function generateSamplePdf(): Uint8Array {
  const objects: string[] = [];
  const addObj = (body: string): number => {
    objects.push(body);
    return objects.length; // 1-indexed PDF object number
  };

  // Reserve 1 = Catalog, 2 = Pages, 3 = Outlines
  const catalogId = addObj('');
  const pagesId = addObj('');
  const outlinesId = addObj('');

  // Fonts: 4 = Times-Roman, 5 = Times-Italic, 6 = Helvetica
  const fontRomanId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman /Encoding /WinAnsiEncoding >>');
  const fontItalicId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Times-Italic /Encoding /WinAnsiEncoding >>');
  const fontSansId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');

  const pageIds: number[] = [];
  for (let i = 0; i < SAMPLE_PAGES.length; i++) {
    const stream = buildPageStream(SAMPLE_PAGES[i], i, SAMPLE_PAGES.length);
    const contentId = addObj(`<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] ` +
        `/Resources << /Font << /F1 ${fontRomanId} 0 R /F2 ${fontItalicId} 0 R /F3 ${fontSansId} 0 R >> >> ` +
        `/Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  }

  // Create outline items (Table of Contents bookmarks)
  const outlineEntries = [
    { title: 'Cover — On Quiet Reading', pageIdx: 0 },
    { title: 'I. Why Margins Matter', pageIdx: 1 },
    { title: 'II. The Warmth of Reflected Tone', pageIdx: 2 },
    { title: 'III. Symmetry of the Open Book', pageIdx: 3 },
    { title: 'IV. The WebXR Pavilion', pageIdx: 4 },
    { title: 'V. Colophon', pageIdx: 5 },
  ];

  const outlineItemIds: number[] = outlineEntries.map(() => addObj(''));
  for (let i = 0; i < outlineEntries.length; i++) {
    const entry = outlineEntries[i];
    const id = outlineItemIds[i];
    const prevPart = i > 0 ? `/Prev ${outlineItemIds[i - 1]} 0 R ` : '';
    const nextPart = i < outlineEntries.length - 1 ? `/Next ${outlineItemIds[i + 1]} 0 R ` : '';
    objects[id - 1] =
      `<< /Title (${escapePdfText(entry.title)}) /Parent ${outlinesId} 0 R ` +
      `${prevPart}${nextPart}/Dest [${pageIds[entry.pageIdx]} 0 R /Fit] >>`;
  }

  objects[outlinesId - 1] =
    `<< /Type /Outlines /First ${outlineItemIds[0]} 0 R ` +
    `/Last ${outlineItemIds[outlineItemIds.length - 1]} 0 R /Count ${outlineItemIds.length} >>`;

  objects[pagesId - 1] =
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  objects[catalogId - 1] =
    `<< /Type /Catalog /Pages ${pagesId} 0 R /Outlines ${outlinesId} 0 R /PageMode /UseOutlines >>`;

  // Assemble PDF bytes with accurate xref offsets
  const encoder = new TextEncoder();
  const chunks: string[] = ['%PDF-1.4\n%\xFF\xFF\xFF\xFF\n'];
  // Use pure ASCII header comment to avoid UTF-8 multi-byte drift
  chunks[0] = '%PDF-1.4\n';

  const offsets: number[] = [0];
  let byteOffset = chunks[0].length;

  for (let i = 0; i < objects.length; i++) {
    offsets.push(byteOffset);
    const objStr = `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
    chunks.push(objStr);
    byteOffset += objStr.length;
  }

  const xrefOffset = byteOffset;
  let xref = `xref\n0 ${objects.length + 1}\n`;
  xref += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\n`;
  xref += `startxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(xref);

  return encoder.encode(chunks.join(''));
}
