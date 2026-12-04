function tokens(block) {
  return Object.fromEntries([...block.matchAll(/--studio-([\w-]+):\s*(#[0-9a-f]{6}|var\(--studio-([\w-]+)\));/gi)]
    .map(([, name, value, alias]) => [name, alias || value]));
}

export function themeColors(css, mode) {
  const shared = css.match(/:root\s*\{([^}]*)\}/)?.[1] || '';
  const theme = css.match(new RegExp('\\.' + mode + '-theme\\s*\\{([^}]*)\\}'))?.[1];
  if (!theme) throw new Error('Missing studio theme: ' + mode);
  const colors = { ...tokens(shared), ...tokens(theme) };
  const resolve = name => colors[name]?.startsWith('#') ? colors[name] : colors[name] && resolve(colors[name]);
  return Object.fromEntries(Object.keys(colors).map(name => [name, resolve(name)]));
}
