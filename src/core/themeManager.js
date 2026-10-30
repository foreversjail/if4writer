/**
 * 테마 엔진 & 타이포그래피 커스텀 패널 컨트롤러
 * - 7대 기본 테마 프리셋 탑재
 * - 배경색, 폰트색, 커서색, 가로 폭, 폰트 패밀리, 폰트 크기, 줄간격, 글자간격, 문단간격, 첫 줄 들여쓰기 실시간 반영
 * - 사용자 커스텀 프리셋 저장 / 원클릭 로드 / 삭제 (LocalStorage 연동)
 */

import {
  appState,
  DEFAULT_TYPOGRAPHY,
  updateThemeState,
  saveCustomPreset,
  deleteCustomPreset,
  onStateEvent,
} from './state.js';

export const BUILTIN_THEME_PRESETS = [
  {
    id: 'ia-light',
    name: 'iA 라이트',
    bgColor: '#F7F7F5',
    textColor: '#1A1A1A',
    cursorColor: '#00AEEF',
  },
  {
    id: 'ia-dark',
    name: 'iA 다크',
    bgColor: '#18181A',
    textColor: '#CCCCCC',
    cursorColor: '#00AEEF',
  },
  {
    id: 'github-light',
    name: '깃허브 라이트',
    bgColor: '#FFFFFF',
    textColor: '#24292F',
    cursorColor: '#0969DA',
  },
  {
    id: 'github-dark',
    name: '깃허브 다크',
    bgColor: '#0D1117',
    textColor: '#C9D1D9',
    cursorColor: '#58A6FF',
  },
  {
    id: 'monokai',
    name: '모노카이',
    bgColor: '#272822',
    textColor: '#F8F8F2',
    cursorColor: '#FD971F',
  },
  {
    id: 'sky',
    name: '하늘색 (Sky)',
    bgColor: '#F0F7FF',
    textColor: '#1E3A5F',
    cursorColor: '#0284C7',
  },
  {
    id: 'lavender',
    name: '라벤더색 (Lavender)',
    bgColor: '#F6F3FF',
    textColor: '#2E1065',
    cursorColor: '#7C3AED',
  },
];

function hexToRgb(hex) {
  const cleaned = String(hex || '').replace('#', '').trim();
  if (cleaned.length === 3) {
    return {
      r: parseInt(cleaned[0] + cleaned[0], 16) || 0,
      g: parseInt(cleaned[1] + cleaned[1], 16) || 0,
      b: parseInt(cleaned[2] + cleaned[2], 16) || 0,
    };
  }
  if (cleaned.length === 6) {
    return {
      r: parseInt(cleaned.slice(0, 2), 16) || 0,
      g: parseInt(cleaned.slice(2, 4), 16) || 0,
      b: parseInt(cleaned.slice(4, 6), 16) || 0,
    };
  }
  return { r: 26, g: 26, b: 26 };
}

function getRelativeLuminance({ r, g, b }) {
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

function shiftColorHex(hex, amount) {
  const { r, g, b } = hexToRgb(hex);
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
  const nr = clamp(r + amount);
  const ng = clamp(g + amount);
  const nb = clamp(b + amount);
  return (
    '#' +
    [nr, ng, nb]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

/**
 * 현재 appState.theme 값을 문서 루트 CSS 변수로 즉시 적용
 */
export function applyThemeToDOM(theme = appState.theme) {
  const root = document.documentElement;
  const bgRgb = hexToRgb(theme.bgColor);
  const textRgb = hexToRgb(theme.textColor);
  const cursorRgb = hexToRgb(theme.cursorColor);
  const isDark = getRelativeLuminance(bgRgb) < 0.45;

  root.style.setProperty('--bg-color', theme.bgColor);
  root.style.setProperty('--text-color', theme.textColor);
  root.style.setProperty('--cursor-color', theme.cursorColor);

  root.style.setProperty('--subtle-text', `rgba(${textRgb.r}, ${textRgb.g}, ${textRgb.b}, 0.55)`);
  root.style.setProperty('--dim-text-color', `rgba(${textRgb.r}, ${textRgb.g}, ${textRgb.b}, 0.25)`);
  root.style.setProperty('--border-color', `rgba(${textRgb.r}, ${textRgb.g}, ${textRgb.b}, ${isDark ? 0.14 : 0.1})`);
  root.style.setProperty('--hover-bg', `rgba(${textRgb.r}, ${textRgb.g}, ${textRgb.b}, ${isDark ? 0.09 : 0.06})`);
  root.style.setProperty('--active-tab-bg', `rgba(${textRgb.r}, ${textRgb.g}, ${textRgb.b}, ${isDark ? 0.11 : 0.055})`);
  root.style.setProperty('--input-bg', `rgba(${textRgb.r}, ${textRgb.g}, ${textRgb.b}, ${isDark ? 0.08 : 0.04})`);
  root.style.setProperty('--panel-bg', shiftColorHex(theme.bgColor, isDark ? 10 : -4));
  root.style.setProperty('--selection-bg', `rgba(${cursorRgb.r}, ${cursorRgb.g}, ${cursorRgb.b}, ${isDark ? 0.32 : 0.22})`);
  root.style.setProperty('--scrollbar-thumb', `rgba(${textRgb.r}, ${textRgb.g}, ${textRgb.b}, 0.18)`);
  root.style.setProperty('--scrollbar-thumb-hover', `rgba(${textRgb.r}, ${textRgb.g}, ${textRgb.b}, 0.35)`);

  const width = Math.max(400, Math.min(1200, Number(theme.wrapperWidth) || 600));
  const fontSize = Math.max(10, Math.min(42, Number(theme.fontSize) || 18));
  const lineHeight = Math.max(1.1, Math.min(3.2, Number(theme.lineHeight) || 1.6));
  const letterSpacing = Math.max(-0.1, Math.min(0.3, Number(theme.letterSpacing) || 0));
  const paraSpacing = Math.max(0, Math.min(60, Number(theme.paragraphSpacing) ?? 12));
  const indentVal = Math.max(0, Math.min(80, Number(theme.textIndent) || 0));
  const indentUnit = theme.textIndentUnit === 'px' ? 'px' : 'em';

  root.style.setProperty('--wrapper-width', `${width}px`);
  root.style.setProperty('--font-family', theme.fontFamily || DEFAULT_TYPOGRAPHY.fontFamily);
  root.style.setProperty('--font-size', `${fontSize}px`);
  root.style.setProperty('--line-height', String(lineHeight));
  root.style.setProperty('--letter-spacing', `${letterSpacing}em`);
  root.style.setProperty('--paragraph-spacing', `${paraSpacing}px`);
  root.style.setProperty('--text-indent', `${indentVal}${indentUnit}`);
}

export function toggleThemeDrawer(forceState) {
  const drawer = document.getElementById('theme-drawer');
  const backdrop = document.getElementById('theme-backdrop');
  const btn = document.getElementById('btn-theme-panel');
  const next = typeof forceState === 'boolean' ? forceState : !appState.isThemeDrawerOpen;

  appState.isThemeDrawerOpen = next;
  drawer.classList.toggle('hidden', !next);
  backdrop.classList.toggle('hidden', !next);
  btn.classList.toggle('is-active', next);
}

export function initThemeManager() {
  applyThemeToDOM(appState.theme);

  const builtinContainer = document.getElementById('builtin-presets');
  const customListContainer = document.getElementById('custom-presets-list');
  const customNameInput = document.getElementById('custom-preset-name');
  const savePresetBtn = document.getElementById('btn-save-preset');

  const inputBg = document.getElementById('input-bg-color');
  const labelBg = document.getElementById('label-bg-color');
  const inputText = document.getElementById('input-text-color');
  const labelText = document.getElementById('label-text-color');
  const inputCursor = document.getElementById('input-cursor-color');
  const labelCursor = document.getElementById('label-cursor-color');

  const numWidth = document.getElementById('num-wrapper-width');
  const rangeWidth = document.getElementById('range-wrapper-width');
  const selectFontPreset = document.getElementById('select-font-preset');
  const inputFontFamily = document.getElementById('input-font-family');

  const numFontSize = document.getElementById('num-font-size');
  const rangeFontSize = document.getElementById('range-font-size');
  const numLineHeight = document.getElementById('num-line-height');
  const rangeLineHeight = document.getElementById('range-line-height');
  const numLetterSpacing = document.getElementById('num-letter-spacing');
  const rangeLetterSpacing = document.getElementById('range-letter-spacing');
  const numParaSpacing = document.getElementById('num-para-spacing');
  const rangeParaSpacing = document.getElementById('range-para-spacing');
  const numTextIndent = document.getElementById('num-text-indent');
  const rangeTextIndent = document.getElementById('range-text-indent');
  const selectIndentUnit = document.getElementById('select-indent-unit');
  const btnResetTypography = document.getElementById('btn-reset-typography');

  function renderBuiltinPresets() {
    builtinContainer.innerHTML = '';
    for (const preset of BUILTIN_THEME_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'preset-chip' + (appState.theme.presetId === preset.id ? ' is-selected' : '');

      const swatch = document.createElement('span');
      swatch.className = 'preset-swatch';
      swatch.style.backgroundColor = preset.bgColor;

      const dot = document.createElement('span');
      dot.className = 'preset-swatch-dot';
      dot.style.backgroundColor = preset.cursorColor;
      swatch.appendChild(dot);

      const label = document.createElement('span');
      label.textContent = preset.name;

      btn.appendChild(swatch);
      btn.appendChild(label);

      btn.addEventListener('click', () => {
        updateThemeState({
          presetId: preset.id,
          bgColor: preset.bgColor,
          textColor: preset.textColor,
          cursorColor: preset.cursorColor,
        });
      });

      builtinContainer.appendChild(btn);
    }
  }

  function renderCustomPresets() {
    customListContainer.innerHTML = '';
    if (!appState.customPresets.length) {
      const empty = document.createElement('div');
      empty.className = 'custom-preset-empty';
      empty.textContent = '저장된 커스텀 프리셋이 없습니다.';
      customListContainer.appendChild(empty);
      return;
    }

    for (const item of appState.customPresets) {
      const row = document.createElement('div');
      row.className =
        'custom-preset-item' + (appState.theme.presetId === item.id ? ' is-selected' : '');

      const loadBtn = document.createElement('button');
      loadBtn.type = 'button';
      loadBtn.className = 'custom-preset-load';

      const swatch = document.createElement('span');
      swatch.className = 'preset-swatch';
      swatch.style.backgroundColor = item.theme.bgColor;

      const dot = document.createElement('span');
      dot.className = 'preset-swatch-dot';
      dot.style.backgroundColor = item.theme.cursorColor;
      swatch.appendChild(dot);

      const title = document.createElement('span');
      title.textContent = item.name;

      loadBtn.appendChild(swatch);
      loadBtn.appendChild(title);
      loadBtn.addEventListener('click', () => {
        updateThemeState({
          ...item.theme,
          presetId: item.id,
        });
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'custom-preset-del';
      delBtn.title = '프리셋 삭제';
      delBtn.textContent = '삭제';
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        deleteCustomPreset(item.id);
      });

      row.appendChild(loadBtn);
      row.appendChild(delBtn);
      customListContainer.appendChild(row);
    }
  }

  function syncControlsFromState(theme = appState.theme) {
    inputBg.value = theme.bgColor.toLowerCase();
    labelBg.textContent = theme.bgColor.toUpperCase();

    inputText.value = theme.textColor.toLowerCase();
    labelText.textContent = theme.textColor.toUpperCase();

    inputCursor.value = theme.cursorColor.toLowerCase();
    labelCursor.textContent = theme.cursorColor.toUpperCase();

    numWidth.value = theme.wrapperWidth;
    rangeWidth.value = theme.wrapperWidth;

    inputFontFamily.value = theme.fontFamily;
    const matchingOption = Array.from(selectFontPreset.options).find(
      (opt) => opt.value === theme.fontFamily
    );
    selectFontPreset.value = matchingOption ? matchingOption.value : '__custom__';

    numFontSize.value = theme.fontSize;
    rangeFontSize.value = theme.fontSize;

    numLineHeight.value = theme.lineHeight;
    rangeLineHeight.value = theme.lineHeight;

    numLetterSpacing.value = theme.letterSpacing;
    rangeLetterSpacing.value = theme.letterSpacing;

    numParaSpacing.value = theme.paragraphSpacing;
    rangeParaSpacing.value = theme.paragraphSpacing;

    const unit = theme.textIndentUnit === 'px' ? 'px' : 'em';
    selectIndentUnit.value = unit;
    rangeTextIndent.max = unit === 'px' ? '80' : '6';
    rangeTextIndent.step = unit === 'px' ? '2' : '0.25';
    numTextIndent.step = unit === 'px' ? '1' : '0.25';
    numTextIndent.value = theme.textIndent;
    rangeTextIndent.value = theme.textIndent;

    renderBuiltinPresets();
    renderCustomPresets();
  }

  // Color pickers
  inputBg.addEventListener('input', () => {
    updateThemeState({ presetId: 'custom', bgColor: inputBg.value.toUpperCase() });
  });
  inputText.addEventListener('input', () => {
    updateThemeState({ presetId: 'custom', textColor: inputText.value.toUpperCase() });
  });
  inputCursor.addEventListener('input', () => {
    updateThemeState({ presetId: 'custom', cursorColor: inputCursor.value.toUpperCase() });
  });

  // Wrapper width
  const handleWidth = (val) => {
    const clamped = Math.max(400, Math.min(1200, Number(val) || 600));
    updateThemeState({ wrapperWidth: clamped });
  };
  rangeWidth.addEventListener('input', () => handleWidth(rangeWidth.value));
  numWidth.addEventListener('change', () => handleWidth(numWidth.value));

  // Font family
  selectFontPreset.addEventListener('change', () => {
    if (selectFontPreset.value !== '__custom__') {
      updateThemeState({ fontFamily: selectFontPreset.value });
    } else {
      inputFontFamily.focus();
    }
  });
  inputFontFamily.addEventListener('change', () => {
    const val = inputFontFamily.value.trim() || DEFAULT_TYPOGRAPHY.fontFamily;
    updateThemeState({ fontFamily: val });
  });

  // Font size
  const handleFontSize = (val) => {
    const clamped = Math.max(10, Math.min(42, Number(val) || 18));
    updateThemeState({ fontSize: clamped });
  };
  rangeFontSize.addEventListener('input', () => handleFontSize(rangeFontSize.value));
  numFontSize.addEventListener('change', () => handleFontSize(numFontSize.value));

  // Line height
  const handleLineHeight = (val) => {
    const clamped = Math.round(Math.max(1.1, Math.min(3.2, Number(val) || 1.6)) * 100) / 100;
    updateThemeState({ lineHeight: clamped });
  };
  rangeLineHeight.addEventListener('input', () => handleLineHeight(rangeLineHeight.value));
  numLineHeight.addEventListener('change', () => handleLineHeight(numLineHeight.value));

  // Letter spacing
  const handleLetterSpacing = (val) => {
    const parsed = Number(val);
    const safe = Number.isFinite(parsed) ? parsed : 0;
    const clamped = Math.round(Math.max(-0.1, Math.min(0.3, safe)) * 100) / 100;
    updateThemeState({ letterSpacing: clamped });
  };
  rangeLetterSpacing.addEventListener('input', () => handleLetterSpacing(rangeLetterSpacing.value));
  numLetterSpacing.addEventListener('change', () => handleLetterSpacing(numLetterSpacing.value));

  // Paragraph spacing
  const handleParaSpacing = (val) => {
    const parsed = Number(val);
    const safe = Number.isFinite(parsed) ? parsed : 12;
    const clamped = Math.max(0, Math.min(60, Math.round(safe)));
    updateThemeState({ paragraphSpacing: clamped });
  };
  rangeParaSpacing.addEventListener('input', () => handleParaSpacing(rangeParaSpacing.value));
  numParaSpacing.addEventListener('change', () => handleParaSpacing(numParaSpacing.value));

  // Text indent
  const handleIndent = (val) => {
    const parsed = Number(val);
    const safe = Number.isFinite(parsed) ? parsed : 0;
    const maxVal = selectIndentUnit.value === 'px' ? 80 : 10;
    const clamped = Math.max(0, Math.min(maxVal, safe));
    updateThemeState({
      textIndent: clamped,
      textIndentUnit: selectIndentUnit.value,
    });
  };
  rangeTextIndent.addEventListener('input', () => handleIndent(rangeTextIndent.value));
  numTextIndent.addEventListener('change', () => handleIndent(numTextIndent.value));
  selectIndentUnit.addEventListener('change', () => {
    const nextUnit = selectIndentUnit.value;
    const prevUnit = appState.theme.textIndentUnit || 'em';
    const curVal = Number(appState.theme.textIndent) || 0;
    const fontSize = Number(appState.theme.fontSize) || 18;
    let converted = curVal;
    if (prevUnit !== nextUnit && curVal > 0) {
      if (nextUnit === 'px') {
        converted = Math.min(80, Math.round(curVal * fontSize));
      } else {
        converted = Math.min(10, Math.round((curVal / fontSize) * 4) / 4);
      }
    }
    updateThemeState({
      textIndentUnit: nextUnit,
      textIndent: converted,
    });
  });

  // Reset typography
  btnResetTypography.addEventListener('click', () => {
    updateThemeState({ ...DEFAULT_TYPOGRAPHY });
  });

  // Save custom preset
  const doSaveCustomPreset = () => {
    const name = customNameInput.value.trim();
    if (!name) {
      customNameInput.focus();
      return;
    }
    saveCustomPreset(name);
    customNameInput.value = '';
  };
  savePresetBtn.addEventListener('click', doSaveCustomPreset);
  customNameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      doSaveCustomPreset();
    }
  });

  // Drawer open/close bindings
  document.getElementById('btn-theme-panel').addEventListener('click', () => {
    toggleThemeDrawer();
  });
  document.getElementById('close-theme-drawer').addEventListener('click', () => {
    toggleThemeDrawer(false);
  });
  document.getElementById('theme-backdrop').addEventListener('click', () => {
    toggleThemeDrawer(false);
  });

  onStateEvent('themeChanged', (newTheme) => {
    applyThemeToDOM(newTheme);
    syncControlsFromState(newTheme);
  });
  onStateEvent('customPresetsChanged', () => {
    renderCustomPresets();
  });

  syncControlsFromState(appState.theme);
}
