# tabby-save-output (fork)

Fork of [Eugeny/tabby-save-output](https://github.com/Eugeny/tabby-save-output) 3.1.0.

## Why this fork

Upstream cleans terminal output **per chunk**, with a stateless `String.replace` plus
`strip-ansi`. Terminal read() boundaries fall anywhere, so a colour sequence split over
two chunks leaks its tail into the log file:

```
hello        <- what the terminal shows
;32mhello    <- what the log file ends up with
```

On a fast serial line the boundary lands inside a sequence on nearly every line, which
makes the saved log useless for scripted analysis.

## What changed

- `src/util.ts`: `createOutputCleaner()` buffers the unfinished escape sequence and
  joins it with the next chunk, so sequences are never split. OSC strings (window
  titles, hyperlinks) are dropped as well. `cleanupOutput()` stays exported for
  compatibility.
- `src/decorator.ts`, `src/contextMenu.ts`: one cleaner per stream, flushed when the
  session ends.
- `package.json`: dropped the bogus `peerDependencies: {"@angular/core": "^4.0.1"}`
  that made npm 7+ refuse to install the plugin next to any other plugin; version
  bumped to 3.1.1. Build toolchain updated so it builds on current Node
  (ts-loader, dart-sass, webpack 5.113).
- `test/cleaner.test.mjs`: feeds the built bundle the same sample at every chunk size
  from 1 to 64 bytes and 1000 random splits, and compares with the clean text.

## Build and install

```sh
npm install --legacy-peer-deps
npm run build
npm test
npm pack                       # tabby-save-output-3.1.1.tgz
```

Drop the tarball into `%APPDATA%\tabby\plugins\node_modules\tabby-save-output`
(unpack with `tar -xzf ... --strip-components=1`) and add
`"tabby-save-output": "3.1.1"` to `%APPDATA%\tabby\plugins\package.json`, then
restart Tabby. Tabby has no plugin auto-update, so the fork stays in place until you
reinstall it from the registry.

---

# Save Output

#### For the Tabby terminal

This plugin lets you stream console output into a file.

![](https://github.com/Eugeny/tabby-save-output/raw/master/screenshot.png)

Start recording your console output by right clicking and pressing "Save output to file..."
