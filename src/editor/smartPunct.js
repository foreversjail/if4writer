/**
 * 스마트 구두점 및 따옴표 쌍 자동 완성 엔진 (src/editor/smartPunct.js)
 * - 직선 큰따옴표(") / 작은따옴표(') -> 문맥 기반 둥근 따옴표(“ ” / ‘ ’) 변환
 * - 여는 따옴표 입력 시 닫는 따옴표 자동 쌍 완성(“|”, ‘|’) 및 닫는 따옴표 Skip-over 지원
 * - 말줄임표(... -> …) 및 줄표(-- -> —) 실시간 변환
 * - document.execCommand('insertText') 기반으로 네이티브 Ctrl+Z 실행 취소 완벽 호환
 */

import { appState } from '../core/state.js';

const OPEN_CONTEXT_REGEX = /[\s(\[{<«‹「『【〔《〈—–\-“‘]$/;

/**
 * 특정 문단 요소 내부에서 현재 커서(Selection)의 문자 오프셋 및 전체 텍스트를 반환
 */
export function getCaretCharacterOffsetInElement(element) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!element.contains(range.startContainer)) return null;

  const preRange = range.cloneRange();
  preRange.selectNodeContents(element);
  preRange.setEnd(range.startContainer, range.startOffset);
  const start = preRange.toString().length;

  const postRange = range.cloneRange();
  postRange.selectNodeContents(element);
  postRange.setEnd(range.endContainer, range.endOffset);
  const end = postRange.toString().length;

  return {
    start,
    end,
    collapsed: range.collapsed,
    fullText: element.textContent || '',
  };
}

/**
 * 문단 요소 내 문자 인덱스 구간 [startIdx, endIdx]에 해당하는 DOM Range 생성
 */
export function createRangeFromCharacterOffsets(element, startIdx, endIdx) {
  const range = document.createRange();
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, null);

  let charCount = 0;
  let startSet = false;
  let endSet = false;
  let lastTextNode = null;

  let node = walker.nextNode();
  while (node) {
    lastTextNode = node;
    const len = node.nodeValue.length;
    const nextCount = charCount + len;

    if (!startSet && startIdx >= charCount && startIdx <= nextCount) {
      range.setStart(node, startIdx - charCount);
      startSet = true;
    }
    if (!endSet && endIdx >= charCount && endIdx <= nextCount) {
      range.setEnd(node, endIdx - charCount);
      endSet = true;
      break;
    }

    charCount = nextCount;
    node = walker.nextNode();
  }

  if (!startSet) {
    if (lastTextNode) {
      range.setStart(lastTextNode, lastTextNode.nodeValue.length);
    } else {
      range.setStart(element, 0);
    }
  }
  if (!endSet) {
    if (lastTextNode) {
      range.setEnd(lastTextNode, lastTextNode.nodeValue.length);
    } else {
      range.setEnd(element, 0);
    }
  }

  return range;
}

export function setCaretCharacterOffset(element, targetIdx) {
  const range = createRangeFromCharacterOffsets(element, targetIdx, targetIdx);
  const sel = window.getSelection();
  if (!sel) return;
  sel.removeAllRanges();
  sel.addRange(range);
}

function selectCharacterSpan(element, startIdx, endIdx) {
  const range = createRangeFromCharacterOffsets(element, startIdx, endIdx);
  const sel = window.getSelection();
  if (!sel) return;
  sel.removeAllRanges();
  sel.addRange(range);
}

function isOpeningQuoteContext(textBefore) {
  if (!textBefore || textBefore.length === 0) return true;
  return OPEN_CONTEXT_REGEX.test(textBefore);
}

/**
 * 에디터 beforeinput 이벤트에서 스마트 구두점 처리
 * @returns {boolean} 변환이 수행되어 기본 입력을 가로챘으면 true
 */
export function handleSmartPunctBeforeInput(event, findActiveParagraphFn) {
  if (!appState.settings.smartPunctEnabled) return false;
  if (event.isComposing || event.inputType !== 'insertText') return false;

  const ch = event.data;
  if (ch !== '"' && ch !== "'" && ch !== '.' && ch !== '-') {
    return false;
  }

  const para = findActiveParagraphFn();
  if (!para) return false;

  const ctx = getCaretCharacterOffsetInElement(para);
  if (!ctx) return false;

  const { start, end, collapsed, fullText } = ctx;
  const textBefore = fullText.slice(0, start);
  const textAfter = fullText.slice(end);
  const pairEnabled = Boolean(appState.settings.smartQuotePairEnabled);

  // 1 & 2. 직선 따옴표(" / ') -> 둥근 따옴표 변환 + 쌍 자동 완성 + Skip-over
  if (ch === '"' || ch === "'") {
    const openQ = ch === '"' ? '“' : '‘';
    const closeQ = ch === '"' ? '”' : '’';

    // 선택 영역이 있을 때 쌍 완성 옵션이 켜져 있으면 선택 텍스트를 둥근 따옴표로 감싸기
    if (!collapsed && pairEnabled) {
      event.preventDefault();
      const selected = fullText.slice(start, end);
      document.execCommand('insertText', false, `${openQ}${selected}${closeQ}`);
      return true;
    }

    // 닫는 따옴표 바로 앞에서 다시 따옴표를 친 경우 중복 입력 없이 커서만 뒤로 넘김(Skip-over)
    if (collapsed && pairEnabled && textAfter.startsWith(closeQ)) {
      event.preventDefault();
      setCaretCharacterOffset(para, start + 1);
      return true;
    }

    const shouldOpen = isOpeningQuoteContext(textBefore);

    if (shouldOpen && pairEnabled) {
      // 바로 뒤가 일반 글자/숫자가 아닐 때 쌍 완성 후 커서를 정중앙(“|”)으로 이동
      const nextChar = textAfter[0] || '';
      if (!nextChar || /[\s)\]}>.,!?;:”’]/.test(nextChar)) {
        event.preventDefault();
        document.execCommand('insertText', false, `${openQ}${closeQ}`);
        setCaretCharacterOffset(para, start + 1);
        return true;
      }
    }

    event.preventDefault();
    document.execCommand('insertText', false, shouldOpen ? openQ : closeQ);
    return true;
  }

  // 3. 말줄임표 자동 변환 (... -> …)
  if (ch === '.' && collapsed && textBefore.endsWith('..')) {
    event.preventDefault();
    // 먼저 세 번째 마침표를 삽입해 Undo 스택에 '...' 상태를 기록한 뒤 '…'로 치환
    document.execCommand('insertText', false, '.');
    selectCharacterSpan(para, start - 2, start + 1);
    document.execCommand('insertText', false, '…');
    return true;
  }

  // 4. 줄표(Em-dash) 자동 변환 (-- -> —)
  if (ch === '-' && collapsed && textBefore.endsWith('-')) {
    event.preventDefault();
    // 먼저 두 번째 하이픈을 삽입해 Undo 스택에 '--' 상태를 기록한 뒤 '—'로 치환
    document.execCommand('insertText', false, '-');
    selectCharacterSpan(para, start - 1, start + 1);
    document.execCommand('insertText', false, '—');
    return true;
  }

  return false;
}
