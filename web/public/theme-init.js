// A theme pinned with the switch (theme.ts), before the first paint: index.html loads this in its head.
try {
  const theme = localStorage.getItem('ci.theme');
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
} catch {}
