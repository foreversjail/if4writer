/**
 * 4대 문서 포맷(.txt, .rtf, .docx, .hwpx) 순수 텍스트 파서 & 무서식 표준 덮어쓰기 모듈 + 자동저장 타이머
 * (src/formats/fileHandler.js)
 */

import JSZip from 'jszip';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import {
  appState,
  emitStateEvent,
  getActiveTab,
  loadSavedSession,
  onStateEvent,
  saveCurrentSession,
} from '../core/state.js';
import { isTauriEnvironment } from '../core/windowControl.js';
import {
  createNewTab,
  findTabByFilePath,
  markTabSaved,
  renderTabBar,
  switchTab,
} from '../editor/tabManager.js';
import {
  setSaveStatusMessage,
  syncActiveTabFromEditor,
} from '../editor/editorCore.js';

export const SUPPORTED_EXTENSIONS = ['txt', 'rtf', 'docx', 'hwpx'];

const DIALOG_FILTERS = [
  { name: '지원 문서 (*.txt, *.rtf, *.docx, *.hwpx)', extensions: ['txt', 'rtf', 'docx', 'hwpx'] },
  { name: '텍스트 문서 (*.txt)', extensions: ['txt'] },
  { name: '리치 텍스트 문서 (*.rtf)', extensions: ['rtf'] },
  { name: 'MS 워드 문서 (*.docx)', extensions: ['docx'] },
  { name: '한컴 한글 문서 (*.hwpx)', extensions: ['hwpx'] },
];

let autoSaveTimerId = null;
let isAutoSaving = false;

/* ==========================================================================
   공통 유틸리티
   ========================================================================== */

export function getExtensionFromPath(pathOrName) {
  if (!pathOrName) return 'txt';
  const base = String(pathOrName).split(/[\\/]/).pop() || '';
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx === -1 || dotIdx === base.length - 1) return 'txt';
  return base.slice(dotIdx + 1).toLowerCase();
}

export function getFileNameFromPath(filePath) {
  if (!filePath) return 'Untitled.txt';
  return String(filePath).split(/[\\/]/).pop() || 'Untitled.txt';
}

export function formatTimeHMS(date = new Date()) {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function normalizeNewlines(text) {
  return String(text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

/* ==========================================================================
   1. TXT 읽기 / 쓰기 (UTF-8 기본, 구형 CP949/EUC-KR 자동 폴백 읽기 지원)
   ========================================================================== */

export function parseTxtBytes(uint8) {
  try {
    const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
    let text = utf8Decoder.decode(uint8);
    if (text.charCodeAt(0) === 0xfeff) {
      text = text.slice(1);
    }
    return normalizeNewlines(text);
  } catch {
    const cp949Decoder = new TextDecoder('euc-kr');
    return normalizeNewlines(cp949Decoder.decode(uint8));
  }
}

export function buildTxtBytes(plainText) {
  const normalized = normalizeNewlines(plainText);
  return new TextEncoder().encode(normalized);
}

/* ==========================================================================
   2. RTF 순수 텍스트 읽기 / 최소 표준 구조 쓰기
   - 그룹 스택 기반 제어어 제거 (\fonttbl, \colortbl, \stylesheet 등)
   - \par, \line -> \n 변환
   - 한국어 유니코드 이스케이프(\uN?, 음수 부호화 16비트 포함) 및 16진수(\'xx, CP949/EUC-KR) 완벽 복원
   ========================================================================== */

const RTF_IGNORED_DESTINATIONS = new Set([
  'fonttbl',
  'colortbl',
  'stylesheet',
  'info',
  'pict',
  'object',
  'header',
  'footer',
  'headerl',
  'headerr',
  'headerf',
  'footerl',
  'footerr',
  'footerf',
  'footnote',
  'xmlnstbl',
  'themedata',
  'colorschememapping',
  'latentstyles',
  'datastore',
  'rsidtbl',
  'generator',
  'mmathPr',
  'fldinst',
  'listtable',
  'listoverridetable',
  'revtbl',
  'pnseclvl',
]);

export function parseRtfBytes(uint8) {
  let src = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < uint8.length; i += chunkSize) {
    src += String.fromCharCode.apply(null, uint8.subarray(i, i + chunkSize));
  }

  let encodingLabel = 'euc-kr';
  const cpgMatch = src.match(/\\ansicpg(\d+)/);
  if (cpgMatch && cpgMatch[1] === '65001') {
    encodingLabel = 'utf-8';
  }

  let decoder;
  try {
    decoder = new TextDecoder(encodingLabel);
  } catch {
    decoder = new TextDecoder('utf-8');
  }

  const out = [];
  const hexBuffer = [];

  const flushHexBuffer = () => {
    if (hexBuffer.length === 0) return;
    const bytes = new Uint8Array(hexBuffer);
    hexBuffer.length = 0;
    out.push(decoder.decode(bytes));
  };

  const stack = [];
  let state = { uc: 1, ignore: false };
  let skipFallbackCount = 0;

  let i = 0;
  const len = src.length;

  while (i < len) {
    const ch = src[i];

    if (ch === '{') {
      flushHexBuffer();
      stack.push({ ...state });
      skipFallbackCount = 0;
      if (src[i + 1] === '\\' && src[i + 2] === '*') {
        state.ignore = true;
        i += 3;
        continue;
      }
      i++;
      continue;
    }

    if (ch === '}') {
      flushHexBuffer();
      if (stack.length > 0) {
        state = stack.pop();
      }
      skipFallbackCount = 0;
      i++;
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      i++;
      continue;
    }

    if (ch === '\\') {
      const next = src[i + 1];
      if (next === undefined) break;

      if (next === '\\' || next === '{' || next === '}') {
        if (skipFallbackCount > 0) {
          skipFallbackCount--;
        } else if (!state.ignore) {
          flushHexBuffer();
          out.push(next);
        }
        i += 2;
        continue;
      }

      if (next === '\n' || next === '\r') {
        if (!state.ignore) {
          flushHexBuffer();
          out.push('\n');
        }
        i += 2;
        if (next === '\r' && src[i] === '\n') i++;
        continue;
      }

      if (next === '~') {
        if (skipFallbackCount > 0) skipFallbackCount--;
        else if (!state.ignore) {
          flushHexBuffer();
          out.push(' ');
        }
        i += 2;
        continue;
      }

      if (next === '-') {
        i += 2;
        continue;
      }

      if (next === '_') {
        if (skipFallbackCount > 0) skipFallbackCount--;
        else if (!state.ignore) {
          flushHexBuffer();
          out.push('-');
        }
        i += 2;
        continue;
      }

      if (next === "'") {
        const hexStr = src.slice(i + 2, i + 4);
        const byteVal = parseInt(hexStr, 16);
        i += 4;
        if (skipFallbackCount > 0) {
          skipFallbackCount--;
          continue;
        }
        if (!state.ignore && !Number.isNaN(byteVal)) {
          hexBuffer.push(byteVal);
        }
        continue;
      }

      if (!/[a-zA-Z]/.test(next)) {
        if (next === '*') {
          state.ignore = true;
        }
        i += 2;
        continue;
      }

      let j = i + 1;
      while (j < len && /[a-zA-Z]/.test(src[j])) j++;
      const word = src.slice(i + 1, j);

      let k = j;
      if (k < len && (src[k] === '-' || src[k] === '+')) k++;
      while (k < len && /[0-9]/.test(src[k])) k++;
      const paramStr = src.slice(j, k);
      const hasParam = paramStr.length > 0 && paramStr !== '-' && paramStr !== '+';
      const paramVal = hasParam ? parseInt(paramStr, 10) : null;

      if (src[k] === ' ') k++;
      i = k;

      if (RTF_IGNORED_DESTINATIONS.has(word)) {
        flushHexBuffer();
        state.ignore = true;
        continue;
      }

      if (word === 'uc' && hasParam) {
        state.uc = Math.max(0, paramVal);
        continue;
      }

      if (word === 'u' && hasParam) {
        flushHexBuffer();
        skipFallbackCount = state.uc;
        if (!state.ignore) {
          let codeUnit = paramVal;
          if (codeUnit < 0) codeUnit += 65536;
          out.push(String.fromCharCode(codeUnit & 0xffff));
        }
        continue;
      }

      flushHexBuffer();

      if (state.ignore) continue;

      if (word === 'par' || word === 'line' || word === 'sect' || word === 'page' || word === 'row') {
        out.push('\n');
      } else if (word === 'tab' || word === 'cell') {
        out.push('\t');
      } else if (word === 'emdash') {
        out.push('—');
      } else if (word === 'endash') {
        out.push('–');
      } else if (word === 'lquote') {
        out.push('‘');
      } else if (word === 'rquote') {
        out.push('’');
      } else if (word === 'ldblquote') {
        out.push('“');
      } else if (word === 'rdblquote') {
        out.push('”');
      }
      continue;
    }

    if (skipFallbackCount > 0) {
      skipFallbackCount--;
      i++;
      continue;
    }

    if (!state.ignore) {
      flushHexBuffer();
      out.push(ch);
    }
    i++;
  }

  flushHexBuffer();
  return normalizeNewlines(out.join(''));
}

export function buildRtfBytes(plainText) {
  const normalized = normalizeNewlines(plainText);
  const parts = [
    '{\\rtf1\\ansi\\ansicpg949\\uc1\\deff0{\\fonttbl{\\f0\\fnil Malgun Gothic;}}\\f0\\fs22\\pard ',
  ];

  for (let i = 0; i < normalized.length; i++) {
    const code = normalized.charCodeAt(i);
    if (code === 10) {
      parts.push('\\par\n');
    } else if (code === 9) {
      parts.push('\\tab ');
    } else if (code === 92) {
      parts.push('\\\\');
    } else if (code === 123) {
      parts.push('\\{');
    } else if (code === 125) {
      parts.push('\\}');
    } else if (code >= 32 && code <= 126) {
      parts.push(normalized[i]);
    } else {
      const signed = code > 32767 ? code - 65536 : code;
      parts.push(`\\u${signed}?`);
    }
  }

  parts.push('}');
  return new TextEncoder().encode(parts.join(''));
}

/* ==========================================================================
   3. DOCX (MS 워드 OOXML — JSZip) 순수 텍스트 읽기 / 무서식 최소 표준 덮어쓰기
   ========================================================================== */

function extractDocxParagraphText(pElement) {
  let buf = '';
  const walk = (node) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      const ln = child.localName;
      if (ln === 'tbl' || ln === 'drawing' || ln === 'pict' || ln === 'object') {
        continue;
      }
      if (ln === 't') {
        buf += child.textContent || '';
      } else if (ln === 'br' || ln === 'cr') {
        buf += '\n';
      } else if (ln === 'tab') {
        buf += '\t';
      } else {
        walk(child);
      }
    }
  };
  walk(pElement);
  return buf;
}

export async function parseDocxBytes(uint8) {
  const zip = await JSZip.loadAsync(uint8);
  const docFile = zip.file('word/document.xml');
  if (!docFile) {
    throw new Error('유효한 .docx 문서 구조(word/document.xml)를 찾을 수 없습니다.');
  }

  const xmlText = await docFile.async('string');
  const parser = new DOMParser();
  const xmlDoc = parser.parseFromString(xmlText, 'application/xml');

  const paragraphs = [];
  const collectBodyParagraphs = (container) => {
    for (let child = container.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      const ln = child.localName;
      if (ln === 'p') {
        paragraphs.push(extractDocxParagraphText(child));
      } else if (ln === 'sdt' || ln === 'sdtContent' || ln === 'body' || ln === 'document') {
        collectBodyParagraphs(child);
      }
    }
  };

  collectBodyParagraphs(xmlDoc.documentElement);
  return normalizeNewlines(paragraphs.join('\n'));
}

export async function buildDocxBytes(plainText) {
  const lines = normalizeNewlines(plainText).split('\n');

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const docRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`;

  const bodyParagraphsXml = lines
    .map((line) => {
      if (!line) return '<w:p/>';
      return `<w:p><w:r><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`;
    })
    .join('\n    ');

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${bodyParagraphsXml}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`;

  const zip = new JSZip();
  zip.file('[Content_Types].xml', contentTypesXml);
  zip.file('_rels/.rels', rootRelsXml);
  zip.file('word/_rels/document.xml.rels', docRelsXml);
  zip.file('word/document.xml', documentXml);

  return await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}

/* ==========================================================================
   4. HWPX (한컴 오피스 한글 OWPML — JSZip) 순수 텍스트 읽기 / 무서식 표준 덮어쓰기
   ========================================================================== */

function extractHwpxTextElement(tElement) {
  let buf = '';
  for (let node = tElement.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === 3 || node.nodeType === 4) {
      buf += node.nodeValue || '';
    } else if (node.nodeType === 1) {
      const ln = node.localName;
      if (ln === 'lineBreak') {
        buf += '\n';
      } else if (ln === 'tab') {
        buf += '\t';
      } else if (ln === 'fwSpace' || ln === 'nbSpace') {
        buf += ' ';
      }
    }
  }
  return buf;
}

function extractHwpxParagraphText(pElement) {
  let buf = '';
  const walk = (el) => {
    for (let child = el.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      const ln = child.localName;
      if (
        ln === 'tbl' ||
        ln === 'pic' ||
        ln === 'container' ||
        ln === 'rect' ||
        ln === 'ellipse' ||
        ln === 'line' ||
        ln === 'polygon' ||
        ln === 'footNote' ||
        ln === 'endNote' ||
        ln === 'header' ||
        ln === 'footer'
      ) {
        continue;
      }
      if (ln === 't') {
        buf += extractHwpxTextElement(child);
      } else {
        walk(child);
      }
    }
  };
  walk(pElement);
  return buf;
}

export async function parseHwpxBytes(uint8) {
  const zip = await JSZip.loadAsync(uint8);

  const sectionNames = Object.keys(zip.files)
    .filter((name) => /^Contents\/section\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const numA = parseInt((a.match(/section(\d+)\.xml/i) || [])[1] || '0', 10);
      const numB = parseInt((b.match(/section(\d+)\.xml/i) || [])[1] || '0', 10);
      return numA - numB;
    });

  if (sectionNames.length === 0) {
    throw new Error('유효한 .hwpx 문서 섹션(Contents/section0.xml)을 찾을 수 없습니다.');
  }

  const parser = new DOMParser();
  const paragraphs = [];

  for (const secName of sectionNames) {
    const xmlStr = await zip.file(secName).async('string');
    const xmlDoc = parser.parseFromString(xmlStr, 'application/xml');
    const root = xmlDoc.documentElement;
    if (!root) continue;

    for (let child = root.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 1 && child.localName === 'p') {
        paragraphs.push(extractHwpxParagraphText(child));
      }
    }
  }

  return normalizeNewlines(paragraphs.join('\n'));
}

const DEFAULT_HWPX_SEC_OPEN = `<hs:sec xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hp10="http://www.hancom.co.kr/hwpml/2016/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hhs="http://www.hancom.co.kr/hwpml/2011/history" xmlns:hm="http://www.hancom.co.kr/hwpml/2011/master-page" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf/" xmlns:ooxmlchart="http://www.hancom.co.kr/hwpml/2016/ooxmlchart" xmlns:hwpunitchar="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar" xmlns:epub="http://www.idpf.org/2007/ops" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0">`;

const DEFAULT_HWPX_FIRST_RUN_SETUP = `<hp:run charPrIDRef="0"><hp:secPr id="" textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" tabStopVal="4000" tabStopUnit="HWPUNIT" outlineShapeIDRef="1" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0"><hp:grid lineGrid="0" charGrid="0" wonggojiFormat="0"/><hp:startNum pageStartsOn="BOTH" page="0" pic="0" tbl="0" equation="0"/><hp:visibility hideFirstHeader="0" hideFirstFooter="0" hideFirstMasterPage="0" border="SHOW_ALL" fill="SHOW_ALL" hideFirstPageNum="0" hideFirstEmptyLine="0" showLineNumber="0"/><hp:lineNumberShape restartType="0" countBy="0" distance="0" startNumber="0"/><hp:pagePr landscape="WIDELY" width="59528" height="84186" gutterType="LEFT_ONLY"><hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"/></hp:pagePr><hp:footNotePr><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/><hp:noteLine length="-1" type="SOLID" width="0.12 mm" color="#000000"/><hp:noteSpacing betweenNotes="283" belowLine="567" aboveLine="850"/><hp:numbering type="CONTINUOUS" newNum="1"/><hp:placement place="EACH_COLUMN" beneathText="0"/></hp:footNotePr><hp:endNotePr><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/><hp:noteLine length="14692344" type="SOLID" width="0.12 mm" color="#000000"/><hp:noteSpacing betweenNotes="0" belowLine="567" aboveLine="850"/><hp:numbering type="CONTINUOUS" newNum="1"/><hp:placement place="END_OF_DOCUMENT" beneathText="0"/></hp:endNotePr><hp:pageBorderFill type="BOTH" borderFillIDRef="1" textBorder="PAPER" headerInside="0" footerInside="0" fillArea="PAPER"><hp:offset left="1417" right="1417" top="1417" bottom="1417"/></hp:pageBorderFill><hp:pageBorderFill type="EVEN" borderFillIDRef="1" textBorder="PAPER" headerInside="0" footerInside="0" fillArea="PAPER"><hp:offset left="1417" right="1417" top="1417" bottom="1417"/></hp:pageBorderFill><hp:pageBorderFill type="ODD" borderFillIDRef="1" textBorder="PAPER" headerInside="0" footerInside="0" fillArea="PAPER"><hp:offset left="1417" right="1417" top="1417" bottom="1417"/></hp:pageBorderFill></hp:secPr><hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl></hp:run>`;

function buildCleanSection0Xml(lines, secOpenTag = DEFAULT_HWPX_SEC_OPEN, setupRunXml = DEFAULT_HWPX_FIRST_RUN_SETUP) {
  const safeLines = lines.length > 0 ? lines : [''];
  const pXmlList = safeLines.map((line, idx) => {
    const escaped = escapeXml(line);
    if (idx === 0 && setupRunXml) {
      return `  <hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">${setupRunXml}<hp:run charPrIDRef="0"><hp:t>${escaped}</hp:t></hp:run></hp:p>`;
    }
    return `  <hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>${escaped}</hp:t></hp:run></hp:p>`;
  });

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>\n${secOpenTag}\n${pXmlList.join('\n')}\n</hs:sec>`;
}

function extractSecSkeletonFromXml(existingSectionXml) {
  let secOpenTag = DEFAULT_HWPX_SEC_OPEN;
  let setupRunXml = DEFAULT_HWPX_FIRST_RUN_SETUP;

  const openMatch = existingSectionXml.match(/<hs:sec\b[^>]*>/);
  if (openMatch) {
    secOpenTag = openMatch[0];
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(existingSectionXml, 'application/xml');
  const serializer = new XMLSerializer();
  const secPrEl = doc.getElementsByTagNameNS('*', 'secPr')[0];
  const colPrEl = doc.getElementsByTagNameNS('*', 'colPr')[0];

  if (secPrEl) {
    const secPrStr = serializer.serializeToString(secPrEl);
    if (colPrEl) {
      const colParent = colPrEl.parentElement && colPrEl.parentElement.localName === 'ctrl'
        ? colPrEl.parentElement
        : colPrEl;
      const colStr = serializer.serializeToString(colParent);
      setupRunXml = `<hp:run charPrIDRef="0">${secPrStr}${colStr.includes(':ctrl') ? colStr : `<hp:ctrl>${colStr}</hp:ctrl>`}</hp:run>`;
    } else {
      setupRunXml = `<hp:run charPrIDRef="0">${secPrStr}</hp:run>`;
    }
  }

  return { secOpenTag, setupRunXml };
}

function buildMinimalHwpxHeaderXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>
<hh:head xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hp10="http://www.hancom.co.kr/hwpml/2016/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" version="1.4" secCnt="1">
  <hh:beginNum page="1" footnote="1" endnote="1" pic="1" tbl="1" equation="1"/>
  <hh:refList>
    <hh:fontfaces itemCnt="7">
      <hh:fontface lang="HANGUL" fontCnt="1"><hh:font id="0" face="함초롬바탕" type="TTF" isEmbedded="0"/></hh:fontface>
      <hh:fontface lang="LATIN" fontCnt="1"><hh:font id="0" face="함초롬바탕" type="TTF" isEmbedded="0"/></hh:fontface>
      <hh:fontface lang="HANJA" fontCnt="1"><hh:font id="0" face="함초롬바탕" type="TTF" isEmbedded="0"/></hh:fontface>
      <hh:fontface lang="JAPANESE" fontCnt="1"><hh:font id="0" face="함초롬바탕" type="TTF" isEmbedded="0"/></hh:fontface>
      <hh:fontface lang="OTHER" fontCnt="1"><hh:font id="0" face="함초롬바탕" type="TTF" isEmbedded="0"/></hh:fontface>
      <hh:fontface lang="SYMBOL" fontCnt="1"><hh:font id="0" face="함초롬바탕" type="TTF" isEmbedded="0"/></hh:fontface>
      <hh:fontface lang="USER" fontCnt="1"><hh:font id="0" face="함초롬바탕" type="TTF" isEmbedded="0"/></hh:fontface>
    </hh:fontfaces>
    <hh:borderFills itemCnt="1">
      <hh:borderFill id="1" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0">
        <hh:slash type="NONE" Crooked="0" isCounter="0"/>
        <hh:backSlash type="NONE" Crooked="0" isCounter="0"/>
        <hh:leftBorder type="NONE" width="0.1 mm" color="#000000"/>
        <hh:rightBorder type="NONE" width="0.1 mm" color="#000000"/>
        <hh:topBorder type="NONE" width="0.1 mm" color="#000000"/>
        <hh:bottomBorder type="NONE" width="0.1 mm" color="#000000"/>
        <hh:diagonal type="SOLID" width="0.1 mm" color="#000000"/>
      </hh:borderFill>
    </hh:borderFills>
    <hh:charProperties itemCnt="1">
      <hh:charPr id="0" height="1000" textColor="#000000" shadeColor="none" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="1">
        <hh:fontRef hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/>
        <hh:ratio hangul="100" latin="100" hanja="100" japanese="100" other="100" symbol="100" user="100"/>
        <hh:spacing hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/>
        <hh:relSz hangul="100" latin="100" hanja="100" japanese="100" other="100" symbol="100" user="100"/>
        <hh:offset hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/>
      </hh:charPr>
    </hh:charProperties>
    <hh:tabProperties itemCnt="1">
      <hh:tabPr id="0" autoTabLeft="0" autoTabRight="0"/>
    </hh:tabProperties>
    <hh:numberings itemCnt="1">
      <hh:numbering id="1" start="0">
        <hh:paraHead start="1" level="1" align="LEFT" useInstWidth="1" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="DIGIT" charPrIDRef="0" checkable="0">^1.</hh:paraHead>
      </hh:numbering>
    </hh:numberings>
    <hh:paraProperties itemCnt="1">
      <hh:paraPr id="0" tabPrIDRef="0" condense="0" fontLineHeight="0" snapToGrid="1" suppressLineNumbers="0" checked="0">
        <hh:align horizontal="JUSTIFY" vertical="BASELINE"/>
        <hh:heading type="NONE" idRef="0" level="0"/>
        <hh:breakSetting breakLatinWord="KEEP_WORD" breakNonLatinWord="KEEP_WORD" widowOrphan="0" keepWithNext="0" keepLines="0" pageBreakBefore="0" lineWrap="BREAK"/>
        <hh:autoSpacing eAsianEng="0" eAsianNum="0"/>
        <hh:margin><hc:intent value="0" unit="HWPUNIT"/><hc:left value="0" unit="HWPUNIT"/><hc:right value="0" unit="HWPUNIT"/><hc:prev value="0" unit="HWPUNIT"/><hc:next value="0" unit="HWPUNIT"/></hh:margin>
        <hh:lineSpacing type="PERCENT" value="160" unit="HWPUNIT"/>
        <hh:border borderFillIDRef="1" offsetLeft="0" offsetRight="0" offsetTop="0" offsetBottom="0" connect="0" ignoreMargin="0"/>
      </hh:paraPr>
    </hh:paraProperties>
    <hh:styles itemCnt="1">
      <hh:style id="0" type="PARA" name="바탕글" engName="Normal" paraPrIDRef="0" charPrIDRef="0" nextStyleIDRef="0" langID="1042" lockForm="0"/>
    </hh:styles>
    <hh:memoProperties itemCnt="1">
      <hh:memoPr id="0" width="5500" lineWidth="0.12 mm" lineType="SOLID" lineColor="#000000" fillColor="#FFFFCC" activeColor="#FFFF99" memoType="NORMAL"/>
    </hh:memoProperties>
  </hh:refList>
</hh:head>`;
}

export async function buildHwpxBytes(plainText, cachedHwpxUint8 = null) {
  const normalized = normalizeNewlines(plainText);
  const lines = normalized.split('\n');
  const previewText = normalized.slice(0, 1024);

  if (cachedHwpxUint8 && cachedHwpxUint8.byteLength > 0) {
    try {
      const origZip = await JSZip.loadAsync(cachedHwpxUint8);
      const sec0File = origZip.file('Contents/section0.xml');
      if (sec0File) {
        const origSec0Xml = await sec0File.async('string');
        const { secOpenTag, setupRunXml } = extractSecSkeletonFromXml(origSec0Xml);
        const cleanSec0Xml = buildCleanSection0Xml(lines, secOpenTag, setupRunXml);

        const outZip = new JSZip();
        outZip.file('mimetype', 'application/hwp+zip', { compression: 'STORE' });

        for (const [entryPath, fileObj] of Object.entries(origZip.files)) {
          if (fileObj.dir || entryPath === 'mimetype') continue;
          if (/^Contents\/section[1-9]\d*\.xml$/i.test(entryPath)) continue;
          if (/^BinData\//i.test(entryPath)) continue;

          if (entryPath === 'Contents/section0.xml') {
            outZip.file(entryPath, cleanSec0Xml, { compression: 'DEFLATE' });
          } else if (entryPath === 'Preview/PrvText.txt') {
            outZip.file(entryPath, previewText, { compression: 'DEFLATE' });
          } else if (entryPath === 'Contents/content.hpf') {
            let hpfStr = await fileObj.async('string');
            hpfStr = hpfStr
              .replace(/<opf:item\b[^>]*href="Contents\/section[1-9]\d*\.xml"[^>]*\/>/gi, '')
              .replace(/<opf:itemref\b[^>]*idref="section[1-9]\d*"[^>]*\/>/gi, '')
              .replace(/<opf:item\b[^>]*href="BinData\/[^"]*"[^>]*\/>/gi, '');
            outZip.file(entryPath, hpfStr, { compression: 'DEFLATE' });
          } else {
            const bytes = await fileObj.async('uint8array');
            outZip.file(entryPath, bytes, { compression: 'DEFLATE' });
          }
        }

        return await outZip.generateAsync({ type: 'uint8array' });
      }
    } catch (err) {
      console.warn('[fileHandler] 원본 HWPX 뼈대 재활용 중 폴백 전환:', err);
    }
  }

  const versionXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>
<hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" targetApplication="WORDPROCESSOR" major="5" minor="1" micro="0" buildNumber="1" os="1" xmlVersion="1.4" application="if4writer" appVersion="1.0.0"/>`;

  const containerXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>
<ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf">
  <ocf:rootfiles>
    <ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/>
  </ocf:rootfiles>
</ocf:container>`;

  const manifestXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>
<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>`;

  const contentHpf = `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>
<opf:package xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf/" version="" unique-identifier="" id="">
  <opf:metadata>
    <opf:title/>
    <opf:language>ko</opf:language>
  </opf:metadata>
  <opf:manifest>
    <opf:item id="header" href="Contents/header.xml" media-type="application/xml"/>
    <opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/>
  </opf:manifest>
  <opf:spine>
    <opf:itemref idref="header" linear="yes"/>
    <opf:itemref idref="section0" linear="yes"/>
  </opf:spine>
</opf:package>`;

  const headerXml = buildMinimalHwpxHeaderXml();
  const section0Xml = buildCleanSection0Xml(lines);

  const zip = new JSZip();
  zip.file('mimetype', 'application/hwp+zip', { compression: 'STORE' });
  zip.file('version.xml', versionXml, { compression: 'DEFLATE' });
  zip.file('META-INF/container.xml', containerXml, { compression: 'DEFLATE' });
  zip.file('META-INF/manifest.xml', manifestXml, { compression: 'DEFLATE' });
  zip.file('Contents/content.hpf', contentHpf, { compression: 'DEFLATE' });
  zip.file('Contents/header.xml', headerXml, { compression: 'DEFLATE' });
  zip.file('Contents/section0.xml', section0Xml, { compression: 'DEFLATE' });
  zip.file('Preview/PrvText.txt', previewText, { compression: 'DEFLATE' });

  return await zip.generateAsync({ type: 'uint8array' });
}

/* ==========================================================================
   통합 바이너리 <-> 순수 텍스트 변환 라우터
   ========================================================================== */

export async function parseDocumentBytesByExt(ext, uint8) {
  const lower = String(ext || 'txt').toLowerCase();
  if (lower === 'txt') return parseTxtBytes(uint8);
  if (lower === 'rtf') return parseRtfBytes(uint8);
  if (lower === 'docx') return await parseDocxBytes(uint8);
  if (lower === 'hwpx') return await parseHwpxBytes(uint8);
  throw new Error(`지원하지 않는 파일 확장자입니다: .${lower}`);
}

export async function serializeDocumentBytesByExt(ext, plainText, hwpxCache = null) {
  const lower = String(ext || 'txt').toLowerCase();
  if (lower === 'txt') return buildTxtBytes(plainText);
  if (lower === 'rtf') return buildRtfBytes(plainText);
  if (lower === 'docx') return await buildDocxBytes(plainText);
  if (lower === 'hwpx') return await buildHwpxBytes(plainText, hwpxCache);
  return buildTxtBytes(plainText);
}

/* ==========================================================================
   파일 시스템 I/O (Tauri 백엔드 + 웹 브라우저 폴백) 및 이전 작업 세션 복원
   ========================================================================== */

async function readNativeFileBytes(filePath) {
  const raw = await invoke('read_file_bytes', { path: filePath });
  return raw instanceof Uint8Array ? raw : new Uint8Array(raw);
}

async function writeNativeFileBytes(filePath, uint8) {
  await invoke('write_file_bytes', {
    path: filePath,
    data: Array.from(uint8),
  });
}

export async function openFileFromPath(filePath, options = {}) {
  const { activate = true, initialScrollTop = 0, silent = false } = options;
  if (!filePath) return null;

  const existing = findTabByFilePath(filePath);
  if (existing) {
    if (activate) {
      switchTab(existing.id);
    }
    if (!silent) {
      setSaveStatusMessage(`열린 탭으로 이동됨: ${existing.fileName}`);
    }
    return existing;
  }

  const ext = getExtensionFromPath(filePath);
  if (!SUPPORTED_EXTENSIONS.includes(ext)) {
    if (!silent) {
      setSaveStatusMessage(`지원하지 않는 확장자(.${ext})입니다.`);
    }
    return null;
  }

  try {
    if (!silent) {
      setSaveStatusMessage(`파일 읽는 중… (${getFileNameFromPath(filePath)})`);
    }
    const uint8 = await readNativeFileBytes(filePath);
    const plainText = await parseDocumentBytesByExt(ext, uint8);
    const tab = createNewTab({
      fileName: getFileNameFromPath(filePath),
      filePath,
      ext,
      content: plainText,
      dirty: false,
      scrollTop: initialScrollTop,
      hwpxCache: ext === 'hwpx' ? uint8 : null,
      activate,
    });
    if (!silent) {
      setSaveStatusMessage(`열기 완료 (${formatTimeHMS()})`);
    }
    return tab;
  } catch (err) {
    console.warn('[fileHandler] 파일 열기 실패:', filePath, err);
    if (!silent) {
      setSaveStatusMessage(`열기 실패: ${err.message || err}`);
    }
    return null;
  }
}

/**
 * 앱 실행 시 마지막으로 열어 두었던 파일 탭들과 편집 중이던 활성 탭을 그대로 복원
 */
export async function restorePreviousSession() {
  if (!isTauriEnvironment()) return;

  const session = loadSavedSession();
  if (!session || !Array.isArray(session.tabs) || session.tabs.length === 0) {
    return;
  }

  appState.isRestoringSession = true;
  try {
    for (const item of session.tabs) {
      if (!item || !item.filePath) continue;
      await openFileFromPath(item.filePath, {
        activate: false,
        initialScrollTop: Number(item.scrollTop) || 0,
        silent: true,
      });
    }
  } finally {
    appState.isRestoringSession = false;
  }

  if (appState.tabs.length === 0) {
    saveCurrentSession();
    return;
  }

  const preferredTab =
    (session.activeFilePath && findTabByFilePath(session.activeFilePath)) ||
    appState.tabs[appState.tabs.length - 1];

  if (preferredTab) {
    appState.activeTabId = preferredTab.id;
    renderTabBar();
    emitStateEvent('activeTabChanged', preferredTab);
    setSaveStatusMessage(`이전 작업 복원됨 (${preferredTab.fileName})`);
  }

  saveCurrentSession();
}

export async function openFileFromBrowserBlob(fileObj) {
  const fileName = fileObj.name || 'Untitled.txt';
  const ext = getExtensionFromPath(fileName);
  if (!SUPPORTED_EXTENSIONS.includes(ext)) {
    setSaveStatusMessage(`지원하지 않는 확장자(.${ext})입니다.`);
    return null;
  }

  try {
    const buf = await fileObj.arrayBuffer();
    const uint8 = new Uint8Array(buf);
    const plainText = await parseDocumentBytesByExt(ext, uint8);
    const tab = createNewTab({
      fileName,
      filePath: null,
      ext,
      content: plainText,
      dirty: false,
      hwpxCache: ext === 'hwpx' ? uint8 : null,
      activate: true,
    });
    setSaveStatusMessage(`열기 완료 (${formatTimeHMS()})`);
    return tab;
  } catch (err) {
    console.error('[fileHandler] 브라우저 파일 로드 오류:', err);
    setSaveStatusMessage(`열기 실패: ${err.message || err}`);
    return null;
  }
}

export async function triggerOpenFileDialog() {
  if (isTauriEnvironment()) {
    try {
      const selected = await openDialog({
        multiple: true,
        filters: DIALOG_FILTERS,
      });
      if (!selected) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      for (const p of paths) {
        await openFileFromPath(p);
      }
    } catch (err) {
      console.error('[fileHandler] 파일 열기 다이얼로그 오류:', err);
      setSaveStatusMessage(`다이얼로그 오류: ${err.message || err}`);
    }
    return;
  }

  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = '.txt,.rtf,.docx,.hwpx';
  input.addEventListener('change', async () => {
    if (!input.files) return;
    for (const f of Array.from(input.files)) {
      await openFileFromBrowserBlob(f);
    }
  });
  input.click();
}

/**
 * 특정 탭 저장 (saveAs === true 또는 filePath가 없으면 저장 다이얼로그 오픈)
 * @returns {Promise<boolean>} 저장 성공 여부
 */
export async function saveTab(tab = getActiveTab(), { saveAs = false, silentAutoSave = false } = {}) {
  if (!tab) return false;

  if (tab.id === appState.activeTabId) {
    syncActiveTabFromEditor();
  }

  let targetPath = saveAs ? null : tab.filePath;
  let targetExt = tab.ext || 'txt';

  if (!targetPath) {
    if (silentAutoSave) return false;

    if (isTauriEnvironment()) {
      try {
        const chosen = await saveDialog({
          defaultPath: tab.fileName || 'Untitled.txt',
          filters: DIALOG_FILTERS,
        });
        if (!chosen) return false;
        targetPath = chosen;
        targetExt = getExtensionFromPath(targetPath);
        if (!SUPPORTED_EXTENSIONS.includes(targetExt)) {
          targetPath = `${targetPath}.txt`;
          targetExt = 'txt';
        }
      } catch (err) {
        console.error('[fileHandler] 저장 다이얼로그 오류:', err);
        setSaveStatusMessage(`저장 취소/실패: ${err.message || err}`);
        return false;
      }
    } else {
      const bytes = await serializeDocumentBytesByExt(targetExt, tab.content, tab.hwpxCache);
      const blob = new Blob([bytes], { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = tab.fileName || 'Untitled.txt';
      a.click();
      URL.revokeObjectURL(url);
      markTabSaved(tab.id, {
        hwpxCache: targetExt === 'hwpx' ? bytes : tab.hwpxCache,
      });
      setSaveStatusMessage(`저장 완료 (${formatTimeHMS()})`);
      return true;
    }
  } else {
    targetExt = getExtensionFromPath(targetPath);
  }

  try {
    const outBytes = await serializeDocumentBytesByExt(
      targetExt,
      tab.content,
      targetExt === 'hwpx' ? tab.hwpxCache : null
    );
    await writeNativeFileBytes(targetPath, outBytes);

    markTabSaved(tab.id, {
      filePath: targetPath,
      fileName: getFileNameFromPath(targetPath),
      ext: targetExt,
      hwpxCache: targetExt === 'hwpx' ? outBytes : null,
    });

    if (!silentAutoSave) {
      setSaveStatusMessage(`저장 완료 (${formatTimeHMS()})`);
    }
    return true;
  } catch (err) {
    console.error('[fileHandler] 파일 쓰기 오류:', err);
    setSaveStatusMessage(`저장 실패: ${err.message || err}`);
    return false;
  }
}

/* ==========================================================================
   3. 백그라운드 자동저장(Auto-Save) 엔진 (기본 60초, 커스텀 간격 연동)
   ========================================================================== */

async function runAutoSaveSweep() {
  if (isAutoSaving) return;
  isAutoSaving = true;

  try {
    syncActiveTabFromEditor();
    const candidates = appState.tabs.filter((t) => Boolean(t.filePath) && t.dirty);
    if (candidates.length === 0) return;

    let savedCount = 0;
    for (const tab of candidates) {
      const ok = await saveTab(tab, { saveAs: false, silentAutoSave: true });
      if (ok) savedCount++;
    }

    if (savedCount > 0) {
      setSaveStatusMessage(`자동저장 완료 (${formatTimeHMS()})`);
    }
  } finally {
    isAutoSaving = false;
  }
}

export function restartAutoSaveTimer() {
  if (autoSaveTimerId) {
    clearInterval(autoSaveTimerId);
    autoSaveTimerId = null;
  }

  const sec = Number(appState.settings.autoSaveIntervalSec) || 0;
  if (sec <= 0) return;

  autoSaveTimerId = setInterval(() => {
    runAutoSaveSweep();
  }, sec * 1000);
}

/* ==========================================================================
   드래그 앤 드롭 (Tauri 네이티브 경로 드롭 + 브라우저 파일 드롭) 초기화
   ========================================================================== */

export function initFileHandler() {
  const dropOverlay = document.getElementById('drop-overlay');

  if (isTauriEnvironment()) {
    try {
      const webview = getCurrentWebview();
      webview.onDragDropEvent(async (event) => {
        const type = event.payload.type;
        if (type === 'enter' || type === 'over') {
          dropOverlay.classList.remove('hidden');
        } else if (type === 'leave') {
          dropOverlay.classList.add('hidden');
        } else if (type === 'drop') {
          dropOverlay.classList.add('hidden');
          const paths = event.payload.paths || [];
          for (const p of paths) {
            await openFileFromPath(p);
          }
        }
      });
    } catch (err) {
      console.warn('[fileHandler] Tauri 드래그 앤 드롭 이벤트 등록 실패:', err);
    }
  }

  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      e.preventDefault();
      dragDepth++;
      if (!isTauriEnvironment()) {
        dropOverlay.classList.remove('hidden');
      }
    }
  });

  window.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      e.preventDefault();
    }
  });

  window.addEventListener('dragleave', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0 && !isTauriEnvironment()) {
        dropOverlay.classList.add('hidden');
      }
    }
  });

  window.addEventListener('drop', async (e) => {
    if (e.dataTransfer?.files?.length) {
      e.preventDefault();
      dragDepth = 0;
      dropOverlay.classList.add('hidden');
      if (!isTauriEnvironment()) {
        for (const f of Array.from(e.dataTransfer.files)) {
          await openFileFromBrowserBlob(f);
        }
      }
    }
  });

  onStateEvent('settingsChanged', () => {
    restartAutoSaveTimer();
  });

  restartAutoSaveTimer();
}
