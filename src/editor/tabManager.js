/**
 * 다중 탭(Multi-Tab) 매니저
 * - 단일/다중 파일 탭 생성, 전환, 닫기, 수정됨(●) 표시
 * - 초기 실행 및 모든 탭 닫기 시 임시 파일 생성 없이 깨끗한 빈 화면(0-tab) 상태 유지
 * - 열린 파일 탭 목록 및 마지막 활성 탭 세션 자동 동기화
 * - 미저장 변경사항 확인 모달([저장] [저장 안 함] [취소]) 연동
 */

import {
  appState,
  emitStateEvent,
  getActiveTab,
  getTabById,
  saveCurrentSession,
} from '../core/state.js';
import { updateNativeWindowTitle } from '../core/windowControl.js';

let saveTabHandler = null;

export function setTabSaveHandler(fn) {
  saveTabHandler = fn;
}

function createTabId() {
  return `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export function normalizePathKey(filePath) {
  if (!filePath) return null;
  return String(filePath).replace(/\\/g, '/').toLowerCase();
}

export function findTabByFilePath(filePath) {
  const key = normalizePathKey(filePath);
  if (!key) return null;
  return appState.tabs.find((t) => normalizePathKey(t.filePath) === key) || null;
}

/**
 * 커스텀 미저장 변경사항 확인 모달 호출
 * @returns {Promise<'save' | 'discard' | 'cancel'>}
 */
export function showUnsavedConfirmModal(fileName) {
  return new Promise((resolve) => {
    const modal = document.getElementById('confirm-modal');
    const msgEl = document.getElementById('confirm-modal-message');
    const btnSave = document.getElementById('confirm-btn-save');
    const btnDiscard = document.getElementById('confirm-btn-discard');
    const btnCancel = document.getElementById('confirm-btn-cancel');

    const label = fileName ? `"${fileName}"에 ` : '';
    msgEl.textContent = `${label}저장하지 않은 변경사항이 있습니다. 저장하시겠습니까?`;

    appState.isConfirmModalOpen = true;
    modal.classList.remove('hidden');
    btnSave.focus();

    const cleanup = (choice) => {
      appState.isConfirmModalOpen = false;
      modal.classList.add('hidden');
      btnSave.removeEventListener('click', onSave);
      btnDiscard.removeEventListener('click', onDiscard);
      btnCancel.removeEventListener('click', onCancel);
      window.removeEventListener('keydown', onKeyDown, true);
      resolve(choice);
    };

    const onSave = () => cleanup('save');
    const onDiscard = () => cleanup('discard');
    const onCancel = () => cleanup('cancel');
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cleanup('cancel');
      }
    };

    btnSave.addEventListener('click', onSave);
    btnDiscard.addEventListener('click', onDiscard);
    btnCancel.addEventListener('click', onCancel);
    window.addEventListener('keydown', onKeyDown, true);
  });
}

function syncWindowTitle() {
  const active = getActiveTab();
  if (!active) {
    updateNativeWindowTitle('if4writer');
    return;
  }
  const prefix = active.dirty ? '● ' : '';
  updateNativeWindowTitle(`${prefix}${active.fileName} — if4writer`);
}

export function renderTabBar() {
  const listEl = document.getElementById('tab-list');
  if (!listEl) return;

  listEl.innerHTML = '';

  for (const tab of appState.tabs) {
    const isActive = tab.id === appState.activeTabId;
    const item = document.createElement('div');
    item.className =
      'tab-item' +
      (isActive ? ' is-active' : '') +
      (tab.dirty ? ' is-dirty' : '');
    item.setAttribute('role', 'tab');
    item.setAttribute('aria-selected', String(isActive));
    item.title = tab.filePath || `${tab.fileName} (미저장 새 문서)`;

    const dot = document.createElement('span');
    dot.className = 'tab-dirty-dot';
    dot.textContent = '●';

    const title = document.createElement('span');
    title.className = 'tab-title';
    title.textContent = tab.fileName;

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'tab-close-btn';
    closeBtn.title = '탭 닫기 (Ctrl+W)';
    closeBtn.setAttribute('aria-label', `${tab.fileName} 닫기`);
    closeBtn.textContent = '×';

    item.addEventListener('click', (e) => {
      if (e.target === closeBtn) return;
      switchTab(tab.id);
    });

    // 마우스 휠 클릭(중간 버튼)으로 탭 닫기 지원
    item.addEventListener('auxclick', (e) => {
      if (e.button === 1) {
        e.preventDefault();
        requestCloseTab(tab.id);
      }
    });

    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      requestCloseTab(tab.id);
    });

    item.appendChild(dot);
    item.appendChild(title);
    item.appendChild(closeBtn);
    listEl.appendChild(item);

    if (isActive) {
      item.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  syncWindowTitle();
}

export function createNewTab(options = {}) {
  const {
    fileName = null,
    filePath = null,
    ext = 'txt',
    content = '',
    dirty = false,
    scrollTop = 0,
    hwpxCache = null,
    activate = true,
  } = options;

  let resolvedName = fileName;
  if (!resolvedName) {
    resolvedName = `Untitled-${appState.untitledCounter++}.${ext}`;
  }

  const newTab = {
    id: createTabId(),
    fileName: resolvedName,
    filePath,
    ext: String(ext).toLowerCase(),
    content,
    dirty,
    scrollTop: Number(scrollTop) || 0,
    hwpxCache,
  };

  appState.tabs.push(newTab);
  if (activate || !appState.activeTabId) {
    emitStateEvent('beforeTabSwitch', getActiveTab());
    appState.activeTabId = newTab.id;
    renderTabBar();
    saveCurrentSession();
    emitStateEvent('activeTabChanged', newTab);
  } else {
    renderTabBar();
    saveCurrentSession();
  }

  return newTab;
}

export function switchTab(tabId) {
  if (appState.activeTabId === tabId) return;
  const target = getTabById(tabId);
  if (!target) return;

  emitStateEvent('beforeTabSwitch', getActiveTab());
  appState.activeTabId = target.id;
  renderTabBar();
  saveCurrentSession();
  emitStateEvent('activeTabChanged', target);
}

export function cycleTab(direction = 1) {
  if (appState.tabs.length <= 1) return;
  const idx = appState.tabs.findIndex((t) => t.id === appState.activeTabId);
  if (idx === -1) return;
  const nextIdx = (idx + direction + appState.tabs.length) % appState.tabs.length;
  switchTab(appState.tabs[nextIdx].id);
}

export function updateTabContent(tabId, newContent) {
  const tab = getTabById(tabId);
  if (!tab) return;
  if (tab.content === newContent) return;

  tab.content = newContent;
  if (!tab.dirty) {
    tab.dirty = true;
    renderTabBar();
  } else {
    syncWindowTitle();
  }
  emitStateEvent('tabContentUpdated', tab);
}

export function markTabSaved(tabId, meta = {}) {
  const tab = getTabById(tabId);
  if (!tab) return;

  if (meta.filePath !== undefined) tab.filePath = meta.filePath;
  if (meta.fileName !== undefined) tab.fileName = meta.fileName;
  if (meta.ext !== undefined) tab.ext = String(meta.ext).toLowerCase();
  if (meta.hwpxCache !== undefined) tab.hwpxCache = meta.hwpxCache;
  tab.dirty = false;

  renderTabBar();
  saveCurrentSession();
  emitStateEvent('tabSaved', tab);
}

export async function requestCloseTab(tabId = appState.activeTabId) {
  const tab = getTabById(tabId);
  if (!tab) return false;

  // 현재 활성 탭이면 에디터 최신 텍스트를 동기화하도록 알림
  if (tab.id === appState.activeTabId) {
    emitStateEvent('beforeTabSwitch', tab);
  }

  if (tab.dirty) {
    const decision = await showUnsavedConfirmModal(tab.fileName);
    if (decision === 'cancel') return false;
    if (decision === 'save') {
      if (typeof saveTabHandler === 'function') {
        const savedOk = await saveTabHandler(tab);
        if (!savedOk) return false;
      }
    }
  }

  const removeIdx = appState.tabs.findIndex((t) => t.id === tab.id);
  if (removeIdx === -1) return true;

  const wasActive = tab.id === appState.activeTabId;
  appState.tabs.splice(removeIdx, 1);

  // 모든 탭이 닫히면 임시 탭을 만들지 않고 빈 화면(0-tab) 상태로 전환
  if (appState.tabs.length === 0) {
    appState.activeTabId = null;
    renderTabBar();
    saveCurrentSession();
    emitStateEvent('activeTabChanged', null);
    return true;
  }

  if (wasActive) {
    const nextIdx = Math.min(removeIdx, appState.tabs.length - 1);
    appState.activeTabId = appState.tabs[nextIdx].id;
    renderTabBar();
    saveCurrentSession();
    emitStateEvent('activeTabChanged', appState.tabs[nextIdx]);
  } else {
    renderTabBar();
    saveCurrentSession();
  }

  return true;
}

/**
 * 앱 종료 전 모든 dirty 탭을 순차 점검하고 최종 열린 탭 세션을 저장
 */
export async function confirmAllDirtyTabsBeforeExit() {
  const originallyActiveTab = getActiveTab();
  emitStateEvent('beforeTabSwitch', originallyActiveTab);

  const dirtyTabs = appState.tabs.filter((t) => t.dirty);
  for (const tab of dirtyTabs) {
    switchTab(tab.id);
    const decision = await showUnsavedConfirmModal(tab.fileName);
    if (decision === 'cancel') return false;
    if (decision === 'save') {
      if (typeof saveTabHandler === 'function') {
        const savedOk = await saveTabHandler(tab);
        if (!savedOk) return false;
      }
    }
  }

  // 원래 편집 중이던 파일 탭이 존재하면 활성 탭을 복원한 뒤 최종 세션 저장
  if (originallyActiveTab && originallyActiveTab.filePath && getTabById(originallyActiveTab.id)) {
    appState.activeTabId = originallyActiveTab.id;
  } else if (!getActiveTab()?.filePath) {
    const fallbackFileTab = [...appState.tabs].reverse().find((t) => Boolean(t.filePath));
    if (fallbackFileTab) {
      appState.activeTabId = fallbackFileTab.id;
    }
  }

  saveCurrentSession();
  return true;
}

export function initTabManager() {
  const tabList = document.getElementById('tab-list');
  const addBtn = document.getElementById('btn-add-tab');

  addBtn.addEventListener('click', () => {
    createNewTab({ activate: true });
  });

  // 탭 바 가로 마우스 휠 스크롤 지원
  tabList.addEventListener(
    'wheel',
    (e) => {
      if (e.deltaY !== 0) {
        e.preventDefault();
        tabList.scrollLeft += e.deltaY;
      }
    },
    { passive: false }
  );

  // 초기 실행 시 임시 탭을 자동 생성하지 않음
  renderTabBar();
}
