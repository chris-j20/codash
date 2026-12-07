(() => {
  const key = 'codash:appearance';
  const defaultTint = '#f97316';
  const root = document.documentElement;
  const systemDark = matchMedia('(prefers-color-scheme: dark)');
  const themeColor = document.querySelector('meta[name="theme-color"]');
  const schemeValues = ['system', 'light', 'dark'];

  function readAppearance() {
    try {
      const saved = JSON.parse(localStorage.getItem(key));
      return {
        scheme: schemeValues.includes(saved?.scheme) ? saved.scheme : 'system',
        tint: /^#[0-9a-f]{6}$/i.test(saved?.tint) ? saved.tint.toLowerCase() : defaultTint,
      };
    } catch {
      return { scheme: 'system', tint: defaultTint };
    }
  }

  function luminance(hex) {
    const channels = hex.slice(1).match(/../g).map(pair => {
      const channel = parseInt(pair, 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  }

  let appearance = readAppearance();

  function apply() {
    const { scheme, tint } = appearance;
    root.dataset.scheme = scheme;
    const dark = scheme === 'dark' || (scheme === 'system' && systemDark.matches);
    themeColor.content = dark ? '#20201f' : '#faf9f8';
    if (tint === defaultTint) {
      root.style.removeProperty('--accent');
    } else {
      const brightness = luminance(tint);
      const legible = `color-mix(in srgb, ${tint} 44%, var(--foreground))`;
      root.style.setProperty('--accent', `light-dark(${brightness > 0.27 ? legible : tint}, ${brightness < 0.16 ? legible : tint})`);
    }
  }

  function paintSwatch(element, color) {
    element.style.setProperty('--swatch', color);
    element.style.setProperty('--swatch-ink', luminance(color) >= 0.179 ? '#171717' : '#ffffff');
  }

  apply();
  systemDark.addEventListener('change', apply);

  document.addEventListener('DOMContentLoaded', () => {
    const scheme = document.getElementById('appearance-scheme');
    const picker = document.getElementById('appearance-tint');
    const swatches = [...document.querySelectorAll('button[data-tint]')];
    const custom = picker.closest('.tint-custom');
    swatches.forEach(swatch => paintSwatch(swatch, swatch.dataset.tint));

    function render() {
      scheme.value = appearance.scheme;
      picker.value = appearance.tint;
      for (const swatch of swatches) {
        swatch.setAttribute('aria-pressed', String(swatch.dataset.tint === appearance.tint));
      }
      const selected = !swatches.some(swatch => swatch.dataset.tint === appearance.tint);
      custom.dataset.selected = String(selected);
      if (selected) paintSwatch(custom, appearance.tint);
    }

    function change(values) {
      appearance = { ...appearance, ...values };
      try { localStorage.setItem(key, JSON.stringify(appearance)); } catch {}
      apply();
      render();
    }

    scheme.addEventListener('change', () => change({ scheme: scheme.value }));
    for (const swatch of swatches) {
      swatch.addEventListener('click', () => change({ tint: swatch.dataset.tint }));
    }
    const updatePicker = () => {
      if (picker.value !== appearance.tint) change({ tint: picker.value });
    };
    picker.addEventListener('input', updatePicker);
    picker.addEventListener('change', updatePicker);
    window.addEventListener('storage', event => {
      if (event.key !== key && event.key !== null) return;
      appearance = readAppearance();
      apply();
      render();
    });
    render();
  });
})();
