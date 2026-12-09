// Stage display window (confidence monitor): shows what the control window sends over stage:state.
(function () {
  const display = new LWStage.Display(document.getElementById('stage'));
  let got = false;
  window.lw.onStageState((st) => { got = true; display.update(st); });
  window.lw.getStageState().then((st) => { if (!got && st) display.update(st); });
  // operator keys pressed on this screen still work
  window.addEventListener('keydown', (e) => {
    window.lw.sendProjectorKey({ key: e.key, ctrl: e.ctrlKey, shift: e.shiftKey });
    e.preventDefault();
  });
})();
