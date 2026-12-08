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
