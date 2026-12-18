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

---

# Save Output Plus

#### For the Tabby terminal

This plugin lets you stream console output into a file.

![](https://github.com/Eugeny/tabby-save-output/raw/master/screenshot.png)

Start recording your console output by right clicking and pressing "Save output to file..."

## How it works

Terminal output is enqueued as raw chunks and processed off the output path:
a single async writer strips ANSI codes (with per-stream state so a sequence
split across chunks stays intact) and writes the cleaned text to disk.
The output callback never cleans or waits on I/O.

Each recording keeps an editable line so shell backspaces, overwrites and
ANSI erase-to-end commands work even across reads. For example, typing
`helo`, pressing Backspace and typing `lo` saves `hello`. Wide characters
such as Chinese ideographs occupy two columns.

The writer preserves CR, LF and CRLF. An unfinished line (including a shell
prompt) appears in the file on a line break or when recording stops. Beyond
64 KiB the writer commits a prefix to the same file and keeps only the tail
editable. An abrupt exit can lose text still in memory.

Automatic recordings can be filtered by session type (SSH, serial, local, …)
in the settings page. Filenames carry a timestamp and the settled window
title; empty automatic recordings are removed on close.
