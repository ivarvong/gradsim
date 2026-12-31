// The page for a link the parser refuses (scene.js): what is wrong with it, in its own words, and a way into the simulator.
const STYLE = `
  #refused { position: fixed; inset: 0; z-index: 20; display: flex; flex-direction: column; align-items: flex-start; gap: 20px; overflow: auto; touch-action: pan-y;
    padding: calc(env(safe-area-inset-top, 0px) + 28px) calc(env(safe-area-inset-right, 0px) + 20px) calc(env(safe-area-inset-bottom, 0px) + 24px) calc(env(safe-area-inset-left, 0px) + 20px);
    background: var(--bg); color: var(--ink); -webkit-user-select: text; user-select: text; }
  #refused h1 { font: 700 34px/1.1 var(--font); margin: 0; letter-spacing: -0.02em; }
  #refused p { margin: 0; max-width: 38em; color: var(--dim); font: 500 17px/1.45 var(--font); }
  #refused a { min-height: 44px; display: inline-flex; align-items: center; padding: 0 18px; border-radius: 10px; color: var(--bg); background: var(--ink); text-decoration: none; font: 700 15px/1 var(--font); }
`;
export function showRejection(error) {
  document.title = "gradsim";
  const make = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
  const root = make("div", ""), go = make("a", "Open the simulator");
  root.id = "refused"; go.href = location.pathname;
  root.append(make("h1", "This link can't be opened."), make("p", error.message), go);
  document.head.append(make("style", STYLE)); document.body.append(root);
  window.sim = { refused: true, error: error.code };
  window.gradsimBoot?.frame();
}
