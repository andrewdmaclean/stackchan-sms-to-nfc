// Runs before the stylesheet, avoiding a bright flash on a tablet in a dark booth.
(() => {
  try { document.documentElement.dataset.theme = localStorage.getItem('stackchan-theme') === 'light' ? 'light' : 'dark'; }
  catch { document.documentElement.dataset.theme = 'dark'; }
})();
