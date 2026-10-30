/**
 * if4writer 메인 엔트리 포인트 (src/main.js)
 * - 코어 모듈 초기화(테마 엔진, 프레임리스 창 제어, 다중 탭, 에디터 코어, 4대 포맷 파일 핸들러)
 * - 이전 작업 세션(열어뒀던 파일 탭 & 마지막 편집 파일) 자동 복원
 * - Windows(Ctrl) 및 macOS(Cmd ⌘) 크로스 플랫폼 단축키 호환 및 미저장 데이터 보호 훅 바인딩
 */

import { appState, getActiveTab } from './core/state.js';
import { initThemeManager, toggleThemeDrawer } from './core/themeManager.js';
import {
  initWindowControls,
  setBeforeAppCloseHandler,
  setFocusMode,
} from './core/windowControl.js';
import {
  confirmAllDirtyTabsBeforeExit,
  createNewTab,
  cycleTab,
  initTabManager,
  requestCloseTab,
  setTabSaveHandler,
} from './editor/tabManager.js';
import {
  initEditorCore,
  toggleSettingsModal,
} from './editor/editorCore.js';
import {
  initFileHandler,
  restorePreviousSession,
  saveTab,
  triggerOpenFileDialog,
} from './formats/fileHandler.js';

function isMacOS() {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
}

/**
 * 실행 운영체제(Windows vs macOS)에 맞춰 툴팁 및 단축키 표기를 자동 매칭
 */
function applyPlatformShortcutLabels() {
  if (!isMacOS()) return;

  const btnNew = document.getElementById('btn-new-file');
  const btnOpen = document.getElementById('btn-open-file');
  const btnSave = document.getElementById('btn-save-file');
  const btnFocus = document.getElementById('btn-focus-mode');
  const btnAddTab = document.getElementById('btn-add-tab');
  const emptyBtnNew = document.getElementById('empty-btn-new');
  const emptyBtnOpen = document.getElementById('empty-btn-open');
  const kbdFocus = document.getElementById('kbd-focus-shortcut');

  if (btnNew) btnNew.title = '새 탭 열기 (⌘N)';
  if (btnOpen) btnOpen.title = '파일 열기 (⌘O)';
  if (btnSave) btnSave.title = '저장하기 (⌘S) / 우클릭: 다른 이름으로 저장 (⌘⇧S)';
  if (btnFocus) btnFocus.title = '포커스 모드 토글 (⌃⌘F / ⌘⇧F)';
  if (btnAddTab) btnAddTab.title = '새 탭 열기 (⌘N)';
  if (emptyBtnNew) emptyBtnNew.textContent = '새 파일 (⌘N)';
  if (emptyBtnOpen) emptyBtnOpen.textContent = '파일 열기 (⌘O)';
  if (kbdFocus) kbdFocus.textContent = '⌃⌘F / ⌘⇧F';

  document.querySelectorAll('kbd[data-mod-shortcut]').forEach((el) => {
    const key = el.getAttribute('data-mod-shortcut') || '';
    el.textContent = `⌘+${key.replace('Shift+', '⇧+')}`;
  });
}

function initTopMenuActions() {
  const btnNew = document.getElementById('btn-new-file');
  const btnOpen = document.getElementById('btn-open-file');
  const btnSave = document.getElementById('btn-save-file');
  const emptyBtnNew = document.getElementById('empty-btn-new');
  const emptyBtnOpen = document.getElementById('empty-btn-open');

  btnNew.addEventListener('click', () => {
    createNewTab({ activate: true });
  });

  btnOpen.addEventListener('click', () => {
    triggerOpenFileDialog();
  });

  btnSave.addEventListener('click', () => {
    const active = getActiveTab();
    if (!active) return;
    saveTab(active, { saveAs: false });
  });

  // [저장하기] 우클릭 시 '다른 이름으로 저장' 지원
  btnSave.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const active = getActiveTab();
    if (!active) return;
    saveTab(active, { saveAs: true });
  });

  // 빈 화면(열린 문서 없음) 빠른 시작 버튼
  if (emptyBtnNew) {
    emptyBtnNew.addEventListener('click', () => {
      createNewTab({ activate: true });
    });
  }

  if (emptyBtnOpen) {
    emptyBtnOpen.addEventListener('click', () => {
      triggerOpenFileDialog();
    });
  }
}

function initGlobalShortcuts() {
  window.addEventListener('keydown', (e) => {
    if (appState.isConfirmModalOpen) {
      return;
    }

    const keyLower = (e.key || '').toLowerCase();
    const ctrlOrMeta = e.ctrlKey || e.metaKey;
    const isKeyF = keyLower === 'f' || e.code === 'KeyF';

    // 포커스 모드 토글:
    // - Windows/공통: F11 또는 Ctrl+Shift+F
    // - macOS: Cmd+Ctrl+F 또는 Cmd+Shift+F
    if (
      e.key === 'F11' ||
      (e.metaKey && e.ctrlKey && !e.shiftKey && !e.altKey && isKeyF) ||
      (ctrlOrMeta && e.shiftKey && !e.altKey && isKeyF)
    ) {
      e.preventDefault();
      setFocusMode();
      return;
    }

    // ESC: 열려 있는 모달/드로어 닫기 -> 포커스 모드 해제
    if (e.key === 'Escape') {
      if (appState.isSettingsModalOpen) {
        e.preventDefault();
        toggleSettingsModal(false);
        return;
      }
      if (appState.isThemeDrawerOpen) {
        e.preventDefault();
        toggleThemeDrawer(false);
        return;
      }
      if (appState.isFocusMode) {
        e.preventDefault();
        setFocusMode(false);
        return;
      }
    }

    // 탭 전환:
    // - Windows/macOS 공통: Ctrl + Tab / Ctrl + Shift + Tab
    // - macOS 추가 호환: Cmd + Option + 좌/우 방향키, Cmd + Shift + [ / ]
    if (e.ctrlKey && e.key === 'Tab') {
      e.preventDefault();
      cycleTab(e.shiftKey ? -1 : 1);
      return;
    }
    if (e.metaKey && e.altKey && !e.ctrlKey && !e.shiftKey) {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        cycleTab(1);
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        cycleTab(-1);
        return;
      }
    }
    if (e.metaKey && e.shiftKey && !e.ctrlKey && !e.altKey) {
      if (e.code === 'BracketRight' || e.key === '}') {
        e.preventDefault();
        cycleTab(1);
        return;
      }
      if (e.code === 'BracketLeft' || e.key === '{') {
        e.preventDefault();
        cycleTab(-1);
        return;
      }
    }

    if (!ctrlOrMeta || e.altKey) return;

    // Ctrl/Cmd + N: 새 탭 열기
    if (!e.shiftKey && (keyLower === 'n' || e.code === 'KeyN')) {
      e.preventDefault();
      createNewTab({ activate: true });
      return;
    }

    // Ctrl/Cmd + O: 파일 열기 다이얼로그
    if (!e.shiftKey && (keyLower === 'o' || e.code === 'KeyO')) {
      e.preventDefault();
      triggerOpenFileDialog();
      return;
    }

    // Ctrl/Cmd + Shift + S: 다른 이름으로 저장 (확장자 변경 저장 가능)
    if (e.shiftKey && (keyLower === 's' || e.code === 'KeyS')) {
      e.preventDefault();
      const active = getActiveTab();
      if (active) saveTab(active, { saveAs: true });
      return;
    }

    // Ctrl/Cmd + S: 현재 탭 즉시 저장
    if (!e.shiftKey && (keyLower === 's' || e.code === 'KeyS')) {
      e.preventDefault();
      const active = getActiveTab();
      if (active) saveTab(active, { saveAs: false });
      return;
    }

    // Ctrl/Cmd + W: 현재 탭 닫기
    if (!e.shiftKey && (keyLower === 'w' || e.code === 'KeyW')) {
      e.preventDefault();
      if (getActiveTab()) requestCloseTab();
      return;
    }
  });
}

async function bootstrap() {
  setTabSaveHandler((tab) => saveTab(tab, { saveAs: false }));
  setBeforeAppCloseHandler(() => confirmAllDirtyTabsBeforeExit());

  applyPlatformShortcutLabels();
  initThemeManager();
  initWindowControls();
  initTabManager();
  initEditorCore();
  initFileHandler();
  initTopMenuActions();
  initGlobalShortcuts();

  // 이전 실행에서 열어 두었던 파일 탭 및 마지막 편집 탭 자동 복원
  await restorePreviousSession();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
