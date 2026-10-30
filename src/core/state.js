/**
 * 전역 애플리케이션 상태 및 LocalStorage 영구 동기화 모듈
 * - 열린 탭 목록(id, fileName, filePath, ext, content, dirty, scrollTop, hwpxCache)
 * - 활성 탭 ID, 포커스 모드 상태, 마지막으로 열어뒀던 파일 탭/활성 탭 세션 복원
 * - 현재 테마 & 세부 타이포그래피 설정, 커스텀 프리셋 목록
 * - 에디터 환경 설정(자동저장 간격, 포커스 흐림 모드, 글자수 표시, 스마트 구두점)
 */

const STORAGE_KEYS = {
  LEGACY_THEME_V1: 'if4writer.theme.v1',
  LEGACY_THEME_V2: 'if4writer.theme.v2',
  THEME: 'if4writer.theme.v3',
  CUSTOM_PRESETS: 'if4writer.customPresets.v1',
  SETTINGS: 'if4writer.settings.v1',
  SESSION: 'if4writer.session.v1',
};

export const DEFAULT_TYPOGRAPHY = {
  wrapperWidth: 600,
  fontFamily:
    "'SF Mono', Menlo, Consolas, 'Pretendard', 'Pretendard Variable', 'Apple SD Gothic Neo', 'Malgun Gothic', monospace",
  fontSize: 18,
  lineHeight: 1.6,
  letterSpacing: 0,
  paragraphSpacing: 12,
  textIndent: 0,
  textIndentUnit: 'em',
};

export const DEFAULT_THEME = {
  presetId: 'ia-light',
  bgColor: '#F7F7F5',
  textColor: '#1A1A1A',
  cursorColor: '#00AEEF',
  ...DEFAULT_TYPOGRAPHY,
};

export const DEFAULT_SETTINGS = {
  autoSaveIntervalSec: 60,
  focusDimMode: 'sentence', // 'sentence' | 'paragraph' | 'none'
  charCountMode: 'withSpaces', // 'withSpaces' | 'withoutSpaces'
  showCharCount: true,
  smartPunctEnabled: true,
  smartQuotePairEnabled: true,
};

export const DEFAULT_SESSION = {
  tabs: [],
  activeFilePath: null,
};

function safeLoadJSON(key, fallback) {
  if (typeof window === 'undefined' || !window.localStorage) {
    return structuredClone(fallback);
  }
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return structuredClone(fallback);
    const parsed = JSON.parse(raw);
    if (Array.isArray(fallback)) {
      return Array.isArray(parsed) ? parsed : structuredClone(fallback);
    }
    return { ...structuredClone(fallback), ...parsed };
  } catch (err) {
    console.warn(`[state] LocalStorage 로드 실패 (${key}):`, err);
    return structuredClone(fallback);
  }
}

function safeSaveJSON(key, value) {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    console.warn(`[state] LocalStorage 저장 실패 (${key}):`, err);
  }
}

const OLD_DEFAULT_FONTS = new Set([
  "Consolas, 'Malgun Gothic', monospace",
  "Consolas, 'Pretendard Variable', 'Pretendard', 'Malgun Gothic', monospace",
]);

function loadAndMigrateTheme() {
  if (typeof window === 'undefined' || !window.localStorage) {
    return structuredClone(DEFAULT_THEME);
  }

  const v3Raw = window.localStorage.getItem(STORAGE_KEYS.THEME);
  if (v3Raw) {
    const loaded = safeLoadJSON(STORAGE_KEYS.THEME, DEFAULT_THEME);
    if (String(loaded.fontFamily || '').includes('D2Coding')) {
      loaded.fontFamily = DEFAULT_TYPOGRAPHY.fontFamily;
      safeSaveJSON(STORAGE_KEYS.THEME, loaded);
    }
    return loaded;
  }

  // 기존 v2 / v1 테마 설정에서 사용자 색상은 유지하되 신규 기본 타이포그래피(18px, 1.6, Win/Mac+Pretendard)로 마이그레이션
  const prevKey = window.localStorage.getItem(STORAGE_KEYS.LEGACY_THEME_V2)
    ? STORAGE_KEYS.LEGACY_THEME_V2
    : window.localStorage.getItem(STORAGE_KEYS.LEGACY_THEME_V1)
      ? STORAGE_KEYS.LEGACY_THEME_V1
      : null;

  if (prevKey) {
    const legacy = safeLoadJSON(prevKey, DEFAULT_THEME);
    if (!legacy.fontSize || legacy.fontSize === 17 || legacy.fontSize === 15) {
      legacy.fontSize = DEFAULT_TYPOGRAPHY.fontSize;
    }
    if (!legacy.lineHeight || legacy.lineHeight === 1.8) {
      legacy.lineHeight = DEFAULT_TYPOGRAPHY.lineHeight;
    }
    if (
      !legacy.fontFamily ||
      OLD_DEFAULT_FONTS.has(legacy.fontFamily) ||
      String(legacy.fontFamily).includes('D2Coding')
    ) {
      legacy.fontFamily = DEFAULT_TYPOGRAPHY.fontFamily;
    }
    safeSaveJSON(STORAGE_KEYS.THEME, legacy);
    return legacy;
  }

  return structuredClone(DEFAULT_THEME);
}

const listeners = new Map();

export const appState = {
  tabs: [],
  activeTabId: null,
  untitledCounter: 1,
  isRestoringSession: false,
  isFocusMode: false,
  isThemeDrawerOpen: false,
  isSettingsModalOpen: false,
  isConfirmModalOpen: false,
  theme: loadAndMigrateTheme(),
  customPresets: safeLoadJSON(STORAGE_KEYS.CUSTOM_PRESETS, []),
  settings: safeLoadJSON(STORAGE_KEYS.SETTINGS, DEFAULT_SETTINGS),
};

export function onStateEvent(eventName, handler) {
  if (!listeners.has(eventName)) {
    listeners.set(eventName, new Set());
  }
  listeners.get(eventName).add(handler);
  return () => {
    listeners.get(eventName)?.delete(handler);
  };
}

export function emitStateEvent(eventName, payload) {
  const group = listeners.get(eventName);
  if (!group) return;
  for (const fn of group) {
    try {
      fn(payload);
    } catch (err) {
      console.error(`[state] 이벤트 핸들러 오류 (${eventName}):`, err);
    }
  }
}

export function getActiveTab() {
  return appState.tabs.find((t) => t.id === appState.activeTabId) || null;
}

export function getTabById(tabId) {
  return appState.tabs.find((t) => t.id === tabId) || null;
}

export function updateThemeState(partial) {
  appState.theme = {
    ...appState.theme,
    ...partial,
  };
  safeSaveJSON(STORAGE_KEYS.THEME, appState.theme);
  emitStateEvent('themeChanged', appState.theme);
}

export function saveCustomPreset(name) {
  const trimmed = name.trim();
  if (!trimmed) return null;
  const preset = {
    id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: trimmed,
    theme: {
      ...appState.theme,
    },
  };
  preset.theme.presetId = preset.id;
  appState.customPresets = [...appState.customPresets, preset];
  appState.theme.presetId = preset.id;
  safeSaveJSON(STORAGE_KEYS.CUSTOM_PRESETS, appState.customPresets);
  safeSaveJSON(STORAGE_KEYS.THEME, appState.theme);
  emitStateEvent('customPresetsChanged', appState.customPresets);
  emitStateEvent('themeChanged', appState.theme);
  return preset;
}

export function deleteCustomPreset(presetId) {
  appState.customPresets = appState.customPresets.filter((p) => p.id !== presetId);
  if (appState.theme.presetId === presetId) {
    appState.theme.presetId = 'custom';
    safeSaveJSON(STORAGE_KEYS.THEME, appState.theme);
  }
  safeSaveJSON(STORAGE_KEYS.CUSTOM_PRESETS, appState.customPresets);
  emitStateEvent('customPresetsChanged', appState.customPresets);
  emitStateEvent('themeChanged', appState.theme);
}

export function updateSettingsState(partial) {
  appState.settings = {
    ...appState.settings,
    ...partial,
  };
  safeSaveJSON(STORAGE_KEYS.SETTINGS, appState.settings);
  emitStateEvent('settingsChanged', appState.settings);
}

/**
 * 현재 열려 있는 파일 탭 목록 및 마지막으로 편집 중이던 활성 파일 세션을 LocalStorage에 영구 저장
 */
export function saveCurrentSession() {
  if (appState.isRestoringSession) return;

  const fileBackedTabs = appState.tabs
    .filter((t) => Boolean(t.filePath))
    .map((t) => ({
      filePath: t.filePath,
      scrollTop: Number(t.scrollTop) || 0,
    }));

  const active = getActiveTab();
  const activeFilePath = active && active.filePath ? active.filePath : null;

  safeSaveJSON(STORAGE_KEYS.SESSION, {
    tabs: fileBackedTabs,
    activeFilePath,
  });
}

export function loadSavedSession() {
  const session = safeLoadJSON(STORAGE_KEYS.SESSION, DEFAULT_SESSION);
  if (!Array.isArray(session.tabs)) {
    session.tabs = [];
  }
  return session;
}

export function isAnyOverlayOpen() {
  return (
    appState.isThemeDrawerOpen ||
    appState.isSettingsModalOpen ||
    appState.isConfirmModalOpen
  );
}
