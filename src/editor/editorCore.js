/**
 * 메인 텍스트 에디터 코어 (src/editor/editorCore.js)
 * - 문단(<p>) 기반 무서식 순수 텍스트 편집기 (한글 IME 조합 안전성 & 네이티브 Ctrl+Z 보장)
 * - 열린 탭이 없을 때(0-tab) 빈 화면 상태 전환 지원
 * - 포커스 모드: 커서 줄 세로 정중앙 고정(Typewriter Scrolling) + 문장/문단 하이라이트(Dimming)
 * - 실시간 글자수 계산기(공백 포함 / 공백 제외) 및 [설정] 모달 연동
 */

import {
  appState,
  getActiveTab,
  onStateEvent,
  saveCurrentSession,
  updateSettingsState,
} from '../core/state.js';
import { fadeChromeNow } from '../core/windowControl.js';
import { updateTabContent } from './tabManager.js';
import {
  handleSmartPunctBeforeInput,
  getCaretCharacterOffsetInElement,
  createRangeFromCharacterOffsets,
} from './smartPunct.js';

let isComposingIME = false;
let isProgrammaticRender = false;
let scrollAnimFrame = null;
let scrollHideScrollbarTimer = null;
let sessionScrollSaveTimer = null;

const supportsCSSHighlights =
  typeof window !== 'undefined' &&
  typeof CSS !== 'undefined' &&
  'highlights' in CSS &&
  typeof window.Highlight !== 'undefined';

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * 에디터 내부 DOM에서 순수 텍스트(\n 구분)를 정확히 추출
 */
export function extractPlainTextFromEditor(editorEl) {
  const children = Array.from(editorEl.childNodes);
  if (children.length === 0) return '';

  const lines = [];
  for (const node of children) {
    if (node.nodeType === Node.TEXT_NODE) {
      lines.push(node.nodeValue || '');
      continue;
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      if (node.tagName === 'BR') {
        lines.push('');
        continue;
      }
      let lineBuf = '';
      const childNodes = node.childNodes;
      for (let i = 0; i < childNodes.length; i++) {
        const cn = childNodes[i];
        if (cn.nodeType === Node.TEXT_NODE) {
          lineBuf += cn.nodeValue || '';
        } else if (cn.nodeName === 'BR') {
          if (i < childNodes.length - 1) {
            lineBuf += '\n';
          }
        } else {
          lineBuf += cn.textContent || '';
        }
      }
      lines.push(lineBuf);
    }
  }
  return lines.join('\n').replace(/\u00A0/g, ' ');
}

/**
 * 순수 텍스트를 <p> 문단 구조로 에디터에 렌더링
 */
export function renderPlainTextToEditor(editorEl, plainText) {
  isProgrammaticRender = true;
  const normalized = String(plainText ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');

  const html = lines
    .map((line) => (line.length > 0 ? `<p>${escapeHtml(line)}</p>` : '<p><br></p>'))
    .join('');

  editorEl.innerHTML = html || '<p><br></p>';
  syncPlaceholderState(editorEl, normalized);
  isProgrammaticRender = false;
}

function ensureParagraphStructure(editorEl) {
  if (isComposingIME) return;
  if (editorEl.children.length === 0) {
    const raw = editorEl.textContent || '';
    if (!raw) {
      editorEl.innerHTML = '<p><br></p>';
      placeCaretAtEnd(editorEl.firstElementChild);
    } else {
      const p = document.createElement('p');
      p.textContent = raw;
      editorEl.innerHTML = '';
      editorEl.appendChild(p);
      placeCaretAtEnd(p);
    }
  }
}

function placeCaretAtEnd(el) {
  if (!el) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const sel = window.getSelection();
  if (!sel) return;
  sel.removeAllRanges();
  sel.addRange(range);
}

function syncPlaceholderState(editorEl, text) {
  const isEmpty = !text || text.length === 0;
  editorEl.classList.toggle('is-empty', isEmpty);
}

/**
 * 열린 문서 탭 유무에 따른 빈 화면(Empty State) <-> 에디터 본문 전환
 */
function syncEmptyDocumentView(hasActiveTab) {
  const emptyEl = document.getElementById('empty-state');
  const wrapperEl = document.getElementById('editor-wrapper');
  const scrollEl = document.getElementById('editor-scroll');
  const counterEl = document.getElementById('char-counter');

  if (emptyEl) emptyEl.classList.toggle('hidden', hasActiveTab);
  if (wrapperEl) wrapperEl.classList.toggle('hidden', !hasActiveTab);
  if (scrollEl) scrollEl.classList.toggle('is-no-doc', !hasActiveTab);

  if (!hasActiveTab) {
    if (counterEl) {
      counterEl.textContent = '';
      counterEl.classList.add('is-hidden');
    }
    setSaveStatusMessage('열린 문서 없음');
    if (supportsCSSHighlights) {
      CSS.highlights.delete('active-sentence');
    }
  }
}

/**
 * 현재 커서가 위치한 <p> 문단 요소 탐색
 */
export function findActiveParagraph(editorEl) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  let node = sel.anchorNode;
  if (!node || !editorEl.contains(node)) return null;
  if (node === editorEl) {
    const idx = Math.min(sel.anchorOffset, editorEl.children.length - 1);
    return editorEl.children[Math.max(0, idx)] || null;
  }
  while (node && node.parentElement !== editorEl) {
    node = node.parentElement;
  }
  return node && node.parentElement === editorEl ? node : null;
}

/**
 * 문단 텍스트 내에서 커서 위치(caretOffset)가 속한 현재 문장 구간 [start, end] 계산
 */
function findCurrentSentenceBounds(text, caretOffset) {
  const len = text.length;
  if (len === 0) return [0, 0];

  const boundaryRegex = /[.!?…][”’"')\]}»›」』】〕]*\s+/g;
  const boundaries = [0];
  let match;
  while ((match = boundaryRegex.exec(text)) !== null) {
    boundaries.push(match.index + match[0].length);
  }
  boundaries.push(len);

  for (let i = 0; i < boundaries.length - 1; i++) {
    const s = boundaries[i];
    const e = boundaries[i + 1];
    if (caretOffset >= s && (caretOffset < e || i === boundaries.length - 2)) {
      return [s, e];
    }
  }
  return [0, len];
}

/**
 * 포커스 모드 문장/문단 하이라이트 갱신 (DOM 변형 없이 클래스 & CSS Custom Highlight API 사용)
 */
export function refreshFocusHighlight(editorEl) {
  const shell = document.getElementById('app');
  const mode = appState.settings.focusDimMode;

  shell.classList.toggle('focus-dim-sentence', mode === 'sentence');
  shell.classList.toggle('focus-dim-paragraph', mode === 'paragraph');
  shell.classList.toggle('focus-dim-none', mode === 'none');

  if (!getActiveTab()) {
    if (supportsCSSHighlights) CSS.highlights.delete('active-sentence');
    return;
  }

  const prevActive = editorEl.querySelectorAll('.is-active-para');
  const activePara = findActiveParagraph(editorEl);

  prevActive.forEach((el) => {
    if (el !== activePara) el.classList.remove('is-active-para');
  });

  if (activePara) {
    activePara.classList.add('is-active-para');
  }

  if (!supportsCSSHighlights) return;

  if (!appState.isFocusMode || mode !== 'sentence' || !activePara) {
    CSS.highlights.delete('active-sentence');
    return;
  }

  const ctx = getCaretCharacterOffsetInElement(activePara);
  if (!ctx || !ctx.fullText) {
    CSS.highlights.delete('active-sentence');
    return;
  }

  const [sentStart, sentEnd] = findCurrentSentenceBounds(ctx.fullText, ctx.start);
  const sentenceRange = createRangeFromCharacterOffsets(activePara, sentStart, sentEnd);
  CSS.highlights.set('active-sentence', new window.Highlight(sentenceRange));
}

/**
 * 포커스 모드 시 커서가 위치한 줄(Line)의 Y좌표를 화면 세로 정중앙(50%)에 부드럽게 고정
 */
export function centerCaretLineInViewport(editorEl, immediate = false) {
  if (!appState.isFocusMode || !getActiveTab()) return;

  const scrollContainer = document.getElementById('editor-scroll');
  const sel = window.getSelection();
  if (!scrollContainer || !sel || sel.rangeCount === 0) return;
  if (!editorEl.contains(sel.anchorNode)) return;

  const range = sel.getRangeAt(0).cloneRange();
  range.collapse(true);

  let caretRect = null;
  const rects = range.getClientRects();
  if (rects && rects.length > 0) {
    caretRect = rects[0];
  } else {
    const activePara = findActiveParagraph(editorEl);
    if (activePara) {
      caretRect = activePara.getBoundingClientRect();
    }
  }

  if (!caretRect || (caretRect.top === 0 && caretRect.height === 0)) return;

  const containerRect = scrollContainer.getBoundingClientRect();
  const viewportCenterY = containerRect.top + containerRect.height / 2;
  const caretCenterY = caretRect.top + caretRect.height / 2;
  const deltaY = caretCenterY - viewportCenterY;

  if (Math.abs(deltaY) < 1.5) return;

  const targetScrollTop = Math.max(0, scrollContainer.scrollTop + deltaY);

  if (scrollAnimFrame) {
    cancelAnimationFrame(scrollAnimFrame);
    scrollAnimFrame = null;
  }

  if (immediate) {
    scrollContainer.scrollTop = targetScrollTop;
    return;
  }

  const startScrollTop = scrollContainer.scrollTop;
  const startTime = performance.now();
  const duration = 110;

  const step = (now) => {
    const elapsed = now - startTime;
    const t = Math.min(1, elapsed / duration);
    const eased = 1 - Math.pow(1 - t, 3);
    scrollContainer.scrollTop = startScrollTop + (targetScrollTop - startScrollTop) * eased;
    if (t < 1) {
      scrollAnimFrame = requestAnimationFrame(step);
    } else {
      scrollAnimFrame = null;
    }
  };
  scrollAnimFrame = requestAnimationFrame(step);
}

/**
 * 좌측 하단 실시간 글자수 카운터 업데이트
 */
export function updateCharacterCounter(text) {
  const counterEl = document.getElementById('char-counter');
  if (!counterEl) return;

  if (!getActiveTab()) {
    counterEl.textContent = '';
    counterEl.classList.add('is-hidden');
    return;
  }

  const { showCharCount, charCountMode } = appState.settings;
  counterEl.classList.toggle('is-hidden', !showCharCount);

  const safeText = String(text ?? '');
  if (charCountMode === 'withoutSpaces') {
    const noSpaceLen = safeText.replace(/\s/g, '').length;
    counterEl.textContent = `${noSpaceLen.toLocaleString('ko-KR')}자 (공백 제외)`;
  } else {
    counterEl.textContent = `${safeText.length.toLocaleString('ko-KR')}자 (공백 포함)`;
  }
}

/**
 * 우측 하단 파일/자동저장 상태 메시지 업데이트
 */
export function setSaveStatusMessage(message) {
  const el = document.getElementById('save-status');
  if (el) {
    el.textContent = message;
  }
}

/**
 * [설정] 모달 초기화 및 실시간 LocalStorage 반영
 */
export function toggleSettingsModal(forceState) {
  const modal = document.getElementById('settings-modal');
  const btn = document.getElementById('btn-settings-panel');
  const next = typeof forceState === 'boolean' ? forceState : !appState.isSettingsModalOpen;

  appState.isSettingsModalOpen = next;
  modal.classList.toggle('hidden', !next);
  btn.classList.toggle('is-active', next);
}

function initSettingsModal(editorEl) {
  const inputAutoSave = document.getElementById('setting-autosave-sec');
  const focusRadios = document.querySelectorAll('input[name="focus-dim-mode"]');
  const showCharCheckbox = document.getElementById('setting-show-char-count');
  const charModeRadios = document.querySelectorAll('input[name="char-count-mode"]');
  const smartPunctCheckbox = document.getElementById('setting-smart-punct');
  const smartQuotePairCheckbox = document.getElementById('setting-smart-quote-pair');
  const wrapQuotePair = document.getElementById('wrap-smart-quote-pair');

  function syncSettingsUI(settings = appState.settings) {
    inputAutoSave.value = settings.autoSaveIntervalSec;
    focusRadios.forEach((r) => {
      r.checked = r.value === settings.focusDimMode;
    });
    showCharCheckbox.checked = Boolean(settings.showCharCount);
    charModeRadios.forEach((r) => {
      r.checked = r.value === settings.charCountMode;
    });
    smartPunctCheckbox.checked = Boolean(settings.smartPunctEnabled);
    smartQuotePairCheckbox.checked = Boolean(settings.smartQuotePairEnabled);
    wrapQuotePair.classList.toggle('is-disabled', !settings.smartPunctEnabled);
  }

  inputAutoSave.addEventListener('change', () => {
    const val = Math.max(0, Math.min(3600, Math.round(Number(inputAutoSave.value) || 0)));
    inputAutoSave.value = val;
    updateSettingsState({ autoSaveIntervalSec: val });
  });

  focusRadios.forEach((r) => {
    r.addEventListener('change', () => {
      if (r.checked) {
        updateSettingsState({ focusDimMode: r.value });
      }
    });
  });

  showCharCheckbox.addEventListener('change', () => {
    updateSettingsState({ showCharCount: showCharCheckbox.checked });
  });

  charModeRadios.forEach((r) => {
    r.addEventListener('change', () => {
      if (r.checked) {
        updateSettingsState({ charCountMode: r.value });
      }
    });
  });

  smartPunctCheckbox.addEventListener('change', () => {
    updateSettingsState({ smartPunctEnabled: smartPunctCheckbox.checked });
  });

  smartQuotePairCheckbox.addEventListener('change', () => {
    updateSettingsState({ smartQuotePairEnabled: smartQuotePairCheckbox.checked });
  });

  document.getElementById('btn-settings-panel').addEventListener('click', () => {
    toggleSettingsModal();
  });
  document.getElementById('close-settings-modal').addEventListener('click', () => {
    toggleSettingsModal(false);
  });
  document.getElementById('settings-modal').addEventListener('click', (e) => {
    if (e.target.id === 'settings-modal') {
      toggleSettingsModal(false);
    }
  });

  onStateEvent('settingsChanged', (newSettings) => {
    syncSettingsUI(newSettings);
    const active = getActiveTab();
    updateCharacterCounter(active ? active.content : '');
    refreshFocusHighlight(editorEl);
  });

  syncSettingsUI(appState.settings);
}

export function syncActiveTabFromEditor() {
  const editorEl = document.getElementById('editor');
  const scrollEl = document.getElementById('editor-scroll');
  const active = getActiveTab();
  if (!editorEl || !active) return;

  const currentText = extractPlainTextFromEditor(editorEl);
  active.scrollTop = scrollEl ? scrollEl.scrollTop : 0;
  updateTabContent(active.id, currentText);
}

export function initEditorCore() {
  const editorEl = document.getElementById('editor');
  const scrollEl = document.getElementById('editor-scroll');

  if (!supportsCSSHighlights) {
    document.documentElement.classList.add('no-css-highlights');
  }

  try {
    document.execCommand('defaultParagraphSeparator', false, 'p');
  } catch {
    // 일부 환경 미지원 시 무시
  }

  initSettingsModal(editorEl);

  // 열린 탭이 있을 때만 여백 클릭 시 에디터 포커스 이동
  scrollEl.addEventListener('mousedown', (e) => {
    if (!getActiveTab()) return;
    if (e.target === scrollEl || e.target.id === 'editor-wrapper') {
      e.preventDefault();
      editorEl.focus();
      placeCaretAtEnd(editorEl.lastElementChild || editorEl);
    }
  });

  // 스크롤 시 미니멀 스크롤바 일시 표시 및 활성 탭 스크롤 위치 세션 동기화
  scrollEl.addEventListener(
    'scroll',
    () => {
      scrollEl.classList.add('is-scrolling');
      clearTimeout(scrollHideScrollbarTimer);
      scrollHideScrollbarTimer = setTimeout(() => {
        scrollEl.classList.remove('is-scrolling');
      }, 900);

      const active = getActiveTab();
      if (active) {
        active.scrollTop = scrollEl.scrollTop;
        clearTimeout(sessionScrollSaveTimer);
        sessionScrollSaveTimer = setTimeout(() => {
          saveCurrentSession();
        }, 350);
      }
    },
    { passive: true }
  );

  // 한글 IME 조합 이벤트
  editorEl.addEventListener('compositionstart', () => {
    isComposingIME = true;
  });

  editorEl.addEventListener('compositionend', () => {
    isComposingIME = false;
    ensureParagraphStructure(editorEl);
    handleEditorInputUpdate(editorEl);
  });

  // 스마트 구두점 처리 (beforeinput)
  editorEl.addEventListener('beforeinput', (e) => {
    if (!getActiveTab()) return;
    if (e.inputType === 'insertLineBreak') {
      e.preventDefault();
      document.execCommand('insertParagraph', false, null);
      return;
    }

    handleSmartPunctBeforeInput(e, () => findActiveParagraph(editorEl));
  });

  // 서식 없는 순수 텍스트 붙여넣기 보장 (Ctrl+Z 호환)
  editorEl.addEventListener('paste', (e) => {
    if (!getActiveTab()) return;
    e.preventDefault();
    const rawText = (e.clipboardData || window.clipboardData)?.getData('text/plain') || '';
    if (!rawText) return;

    const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (!normalized.includes('\n')) {
      document.execCommand('insertText', false, normalized);
    } else {
      const lines = normalized.split('\n');
      const html = lines
        .map((line) => (line.length > 0 ? `<p>${escapeHtml(line)}</p>` : '<p><br></p>'))
        .join('');
      document.execCommand('insertHTML', false, html);
    }
  });

  // 타이핑 시 상단바 Auto-Fade & 포커스 스크롤 연동
  editorEl.addEventListener('keydown', (e) => {
    if (!e.ctrlKey && !e.altKey && !e.metaKey && e.key.length === 1) {
      fadeChromeNow();
    } else if (e.key === 'Enter' || e.key === 'Backspace') {
      fadeChromeNow();
    }
  });

  function handleEditorInputUpdate(targetEl) {
    if (isProgrammaticRender || !getActiveTab()) return;
    ensureParagraphStructure(targetEl);

    const text = extractPlainTextFromEditor(targetEl);
    syncPlaceholderState(targetEl, text);

    const active = getActiveTab();
    if (active) {
      updateTabContent(active.id, text);
    }
    updateCharacterCounter(text);
    refreshFocusHighlight(targetEl);
    centerCaretLineInViewport(targetEl, false);
  }

  editorEl.addEventListener('input', () => {
    if (!getActiveTab()) return;
    if (isComposingIME) {
      const text = extractPlainTextFromEditor(editorEl);
      syncPlaceholderState(editorEl, text);
      updateCharacterCounter(text);
      refreshFocusHighlight(editorEl);
      centerCaretLineInViewport(editorEl, false);
      return;
    }
    handleEditorInputUpdate(editorEl);
  });

  // 커서 이동 시 포커스 하이라이트 & 정중앙 스크롤 반영
  document.addEventListener('selectionchange', () => {
    if (document.activeElement !== editorEl || !getActiveTab()) return;
    refreshFocusHighlight(editorEl);
    if (appState.isFocusMode && !isComposingIME) {
      centerCaretLineInViewport(editorEl, false);
    }
  });

  // 탭 전환 전 현재 탭 내용 및 스크롤 위치 백업
  onStateEvent('beforeTabSwitch', (leavingTab) => {
    if (!leavingTab) return;
    leavingTab.content = extractPlainTextFromEditor(editorEl);
    leavingTab.scrollTop = scrollEl.scrollTop;
  });

  // 활성 탭 변경 시 해당 탭 텍스트 로드(또는 0-tab 빈 화면 표시) 및 스크롤 복원
  onStateEvent('activeTabChanged', (tab) => {
    if (!tab) {
      isProgrammaticRender = true;
      editorEl.innerHTML = '<p><br></p>';
      isProgrammaticRender = false;
      syncEmptyDocumentView(false);
      return;
    }

    syncEmptyDocumentView(true);
    renderPlainTextToEditor(editorEl, tab.content);
    updateCharacterCounter(tab.content);
    setSaveStatusMessage(tab.filePath ? tab.fileName : '새 문서 (미저장)');
    editorEl.focus();
    placeCaretAtEnd(editorEl.firstElementChild || editorEl);

    requestAnimationFrame(() => {
      if (appState.isFocusMode) {
        centerCaretLineInViewport(editorEl, true);
      } else {
        scrollEl.scrollTop = tab.scrollTop || 0;
      }
      refreshFocusHighlight(editorEl);
    });
  });

  // 포커스 모드 전환 시 즉시 정중앙 정렬 및 하이라이트 갱신
  onStateEvent('focusModeChanged', (enabled) => {
    refreshFocusHighlight(editorEl);
    if (enabled && getActiveTab()) {
      editorEl.focus();
      requestAnimationFrame(() => {
        centerCaretLineInViewport(editorEl, true);
      });
    }
  });

  // 초기 상태 반영 (열린 탭이 없으면 빈 화면 유지)
  const initialTab = getActiveTab();
  if (initialTab) {
    syncEmptyDocumentView(true);
    renderPlainTextToEditor(editorEl, initialTab.content);
    updateCharacterCounter(initialTab.content);
    editorEl.focus();
  } else {
    syncEmptyDocumentView(false);
  }
}
