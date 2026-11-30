/* Modern Studio: static preview, with no network or persistent storage. */
(function () {
  "use strict";

  document.querySelectorAll(".tab[data-tab]").forEach(function (tab) {
    tab.addEventListener("click", function () {
      document.querySelectorAll(".tab[data-tab]").forEach(function (item) {
        var active = item === tab;
        item.classList.toggle("active", active);
        item.setAttribute("aria-selected", String(active));
      });
      document.querySelectorAll(".tabpane").forEach(function (pane) {
        pane.classList.toggle("active", pane.id === "pane-" + tab.dataset.tab);
      });
    });
  });

  document.querySelectorAll("form").forEach(function (form) {
    form.addEventListener("submit", function (event) { event.preventDefault(); });
  });
  document.querySelectorAll("input, button:not(.tab)").forEach(function (control) {
    control.disabled = true;
    control.title = "화면 미리보기에서는 입력과 저장을 지원하지 않습니다.";
  });
})();
