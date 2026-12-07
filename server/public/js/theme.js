// Light, Dark or System, chosen per device in Settings → Appearance. A classic script loaded in <head> before the
// stylesheet applies, so the page is drawn in the right colours from the start (no flash). It always sets
// <html data-theme="light|dark">: "System" follows the operating system and changes with it.
(function () {
  var KEY = 'cloudy-theme';
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function stored() {
    try { var v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : 'system'; } catch (e) { return 'system'; }
  }
  function apply() {
    var choice = stored();
    var dark = choice === 'dark' || (choice === 'system' && media && media.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#0B1120' : '#F8FAFC');
  }
  if (media) {
    if (media.addEventListener) media.addEventListener('change', apply); else if (media.addListener) media.addListener(apply);
  }
  // Another tab changed it: follow.
  window.addEventListener('storage', function (e) { if (e.key === KEY) apply(); });
  window.cloudyTheme = {
    get: stored,
    set: function (choice) {
      try { choice === 'system' ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, choice); } catch (e) { /* storage unavailable */ }
      apply();
    },
  };
  apply();
  document.addEventListener('DOMContentLoaded', apply);
})();
