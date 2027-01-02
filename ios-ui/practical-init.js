(function () {
  try {
    if (localStorage.getItem('gofer_ios_practical_theme_v1') === '1') {
      document.documentElement.setAttribute('data-ios-theme', 'practical');
    }
  } catch (e) {}
})();
