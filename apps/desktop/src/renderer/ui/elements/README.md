# Elements

Components of [assistant-ui](https://www.assistant-ui.com/) (Elements, MIT, see `LICENSE`), copied into the app the way its registry intends and then adapted:

- icons come from Humbleicons through `Icon`, colours from Saturn's tokens in `styles/theme.css`;
- what opens in place in the originals opens in the side panel here, so nothing pushes the page;
- props hold what Saturn knows. What it does not (a thinking budget, an agent's percentage) is left out.

They hold no state of the app: the views in `ui/` give them their data. The registry has the originals: `https://r.assistant-ui.com/elements-<name>.json`.
