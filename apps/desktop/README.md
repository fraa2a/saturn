# Saturn desktop

Saturn as a Windows app: the same agent, conversations, providers, skills and plugins as `saturn` in the terminal, in a
window.

## Parts

- `src/renderer`: the page, in React. It draws the conversations and talks only through `lib/shell.ts`.
- `src-tauri`: the shell, in Rust with Tauri 2. It owns the window, does what only the system can do (`system.rs`) and
  hands every other request to the engine (`engine.rs`).
- `src/engine`: a Node process where Saturn's code runs. It reads the saved conversations and starts one agent, a Saturn
  in RPC mode, for each open conversation.
- `src/shared/api.ts`: the contract between the three.

The engine starts with the first request and ends with the window. If it stops, its conversations say so and offer to
start again.

## Work on it

It needs Rust and Node 22.19 or newer. Once, at the root of the repository:

    npm install --ignore-scripts
    npm run build

Then, in this folder:

- `npm run dev` runs the app from source. The page reloads as it is edited, the shell builds again by itself, and a
  change in `src/engine` needs a restart.
- `npm run check` formats, lints and checks the types. `npm test` runs the tests.
- `npm run logo` draws the logo and the icons again from the shape of the terminal's Saturn (Python).
- `npm run package` makes the installer in `src-tauri/target/release/bundle/nsis`.

The installer holds a copy of Node and of Saturn with its dependencies. One of them, Claude's Agent SDK, may not be
redistributed: build the installer for yourself, and settle that before publishing it.
