/**
 * Tauri 프레임리스 창 제어, 전체화면 포커스 모드 전환, 상단 바 자동 투명화(Auto-Fade) 컨트롤러
 */

import { getCurrentWindow } from '@tauri-apps/api/window';
import { appState, emitStateEvent, isAnyOverlayOpen } from './state.js';

const AUTO_FADE_IDLE_MS = 3000;

let idleFadeTimer = null;
let isHoveringChrome = false;
let beforeAppCloseHandler = null;
let isClosingConfirmed = false;

export function isTauriEnvironment() {
  return typeof window !== 'undefined' && Boolean(window.__TAURI_INTERNALS__);
}

export function setBeforeAppCloseHandler(handler) {
  beforeAppCloseHandler = handler;
}

export async function updateNativeWindowTitle(titleText) {
  document.title = titleText;
  if (isTauriEnvironment()) {
    try {
      await getCurrentWindow().setTitle(titleText);
    } catch (err) {
      console.warn('[windowControl] 창 제목 변경 실패:', err);
    }
  }
}

/**
 * 포커스 모드 ON / OFF (Tauri 전체화면 연동 + 정중앙 스크롤 트리거)
 */
export async function setFocusMode(enable) {
  const next = typeof enable === 'boolean' ? enable : !appState.isFocusMode;
  if (appState.isFocusMode === next) return;

  appState.isFocusMode = next;

  const shell = document.getElementById('app');
  const focusBtn = document.getElementById('btn-focus-mode');
  shell.classList.toggle('is-focus-mode', next);
  focusBtn.classList.toggle('is-active', next);

  if (isTauriEnvironment()) {
    try {
      await getCurrentWindow().setFullscreen(next);
    } catch (err) {
      console.warn('[windowControl] Tauri 전체화면 전환 실패:', err);
    }
  } else {
    try {
      if (next && !document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else if (!next && document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // 브라우저 권한/제스처 제한 시 레이아웃 포커스 모드만 유지
    }
  }

  emitStateEvent('focusModeChanged', next);
}

/**
 * 상단 메뉴바 & 탭 바 은은한 투명화 (Auto-Fade UX)
 */
export function fadeChromeNow() {
  if (isHoveringChrome || isAnyOverlayOpen()) return;
  const chrome = document.getElementById('chrome-container');
  if (chrome) {
    chrome.classList.add('is-faded');
  }
}

export function revealChromeAndScheduleFade() {
  const chrome = document.getElementById('chrome-container');
  if (chrome) {
    chrome.classList.remove('is-faded');
  }
  clearTimeout(idleFadeTimer);
  idleFadeTimer = setTimeout(() => {
    if (!isHoveringChrome && !isAnyOverlayOpen()) {
      fadeChromeNow();
    }
  }, AUTO_FADE_IDLE_MS);
}

export async function requestApplicationExit() {
  if (isClosingConfirmed) return;

  if (typeof beforeAppCloseHandler === 'function') {
    const canClose = await beforeAppCloseHandler();
    if (!canClose) return;
  }

  isClosingConfirmed = true;
  if (isTauriEnvironment()) {
    try {
      await getCurrentWindow().destroy();
    } catch {
      await getCurrentWindow().close();
    }
  } else {
    window.close();
  }
}

export function initWindowControls() {
  const chrome = document.getElementById('chrome-container');
  const btnMin = document.getElementById('win-minimize');
  const btnMax = document.getElementById('win-maximize');
  const btnClose = document.getElementById('win-close');
  const btnFocus = document.getElementById('btn-focus-mode');

  btnMin.addEventListener('click', async () => {
    if (isTauriEnvironment()) {
      await getCurrentWindow().minimize();
    }
  });

  const handleToggleMaximize = async () => {
    if (!isTauriEnvironment()) return;
    const win = getCurrentWindow();
    if (appState.isFocusMode) {
      await setFocusMode(false);
      return;
    }
    await win.toggleMaximize();
    const maximized = await win.isMaximized();
    btnMax.textContent = maximized ? '❐' : '□';
  };

  btnMax.addEventListener('click', handleToggleMaximize);

  // 상단 빈 영역 더블 클릭 시 최대화/복원
  document.querySelectorAll('[data-tauri-drag-region]').forEach((el) => {
    el.addEventListener('dblclick', (e) => {
      if (e.target === el) {
        handleToggleMaximize();
      }
    });
  });

  btnClose.addEventListener('click', () => {
    requestApplicationExit();
  });

  btnFocus.addEventListener('click', () => {
    setFocusMode();
  });

  // Tauri 네이티브 창 닫기 이벤트(Alt+F4, 작업표시줄 닫기) 가로채기 -> 미저장 보호 연동
  if (isTauriEnvironment()) {
    const win = getCurrentWindow();
    win.onCloseRequested(async (event) => {
      if (isClosingConfirmed) return;
      event.preventDefault();
      await requestApplicationExit();
    });
  } else {
    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement && appState.isFocusMode) {
        appState.isFocusMode = false;
        document.getElementById('app').classList.remove('is-focus-mode');
        btnFocus.classList.remove('is-active');
        emitStateEvent('focusModeChanged', false);
      }
    });
  }

  // Auto-Fade 마우스 및 호버 감지
  chrome.addEventListener('mouseenter', () => {
    isHoveringChrome = true;
    chrome.classList.remove('is-faded');
    clearTimeout(idleFadeTimer);
  });

  chrome.addEventListener('mouseleave', () => {
    isHoveringChrome = false;
    revealChromeAndScheduleFade();
  });

  window.addEventListener(
    'mousemove',
    () => {
      revealChromeAndScheduleFade();
    },
    { passive: true }
  );

  revealChromeAndScheduleFade();
}
