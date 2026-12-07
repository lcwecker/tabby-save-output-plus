// Runs against the built bundle: extracts the src/util.ts module from dist/index.js and
// feeds it terminal output split at arbitrary chunk boundaries.
//
//   npm run build && npm test
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const here = path.dirname(fileURLToPath(import.meta.url))
const bundlePath = path.join(here, '..', 'dist', 'index.js')
const bundle = fs.readFileSync(bundlePath, 'utf8')

// Slice the whole webpack module block for src/util.ts, so the test does not depend on
// how the TypeScript compiler orders declarations inside it. webpack emits either
// `(function (module, exports, __webpack_require__) {...})` or the newer method
// shorthand `(module, exports, __webpack_require__) {...}`.
const moduleId = bundle.indexOf('!*** ./src/util.ts ***!')
const start = bundle.indexOf('\n(', moduleId) + 1
const end = bundle.indexOf('\n/***/ }', start) + '\n/***/ }'.length
if (moduleId < 0 || start < 1 || end < '\n/***/ }'.length) {
    throw new Error(`could not locate the compiled util module in ${bundlePath}`)
}

const block = bundle.slice(start, end)
const factory = block.startsWith('(function')
    ? new Function(`return ${block}`)()
    : new Function(`return function ${block}`)()

// Same regex strip-ansi 5 uses; keeps this test free of dependencies.
const ansiRegex = () => /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-PRZcf-nqry=><]/g
const stripAnsi = input => (typeof input === 'string' ? input.replace(ansiRegex(), '') : input)

const utilExports = {}
const fakeRequire = () => stripAnsi
fakeRequire.d = (exports, definitions) => {
    for (const key of Object.keys(definitions)) {
        Object.defineProperty(exports, key, { enumerable: true, get: definitions[key] })
    }
}
fakeRequire.r = exports => Object.defineProperty(exports, '__esModule', { value: true })
fakeRequire.n = module => (module && module.__esModule ? () => module.default : () => module)

factory({ exports: utilExports }, utilExports, fakeRequire)

const { createOutputCleaner, cleanupOutput } = utilExports
if (typeof createOutputCleaner !== 'function' || typeof cleanupOutput !== 'function') {
    throw new Error('createOutputCleaner / cleanupOutput not exported')
}

const sample =
    '\x1b[32mgreen line\x1b[0m\r\n' +
    '\x1b[1;34mblue line\x1b[0m\r\n' +
    '\x1b[0;33myellow line\x1b[0m\r\n' +
    '\x1b[?25lplain line without escapes\r\n' +
    '\x1b]0;window title\x07after osc\r\n'

const expected =
    'green line\r\n' +
    'blue line\r\n' +
    'yellow line\r\n' +
    'plain line without escapes\r\n' +
    'after osc\r\n'

function feed (text, sizes) {
    const cleaner = createOutputCleaner()
    let out = ''
    let offset = 0
    let i = 0
    while (offset < text.length) {
        const size = sizes[i++ % sizes.length]
        out += cleaner.push(text.slice(offset, offset + size))
        offset += size
    }
    return out + cleaner.flush()
}

let failures = 0

function check (name, actual, wanted) {
    if (actual !== wanted) {
        failures++
        console.error(`FAIL ${name}`)
        console.error(`  wanted: ${JSON.stringify(wanted.slice(0, 120))}`)
        console.error(`  actual: ${JSON.stringify(actual.slice(0, 120))}`)
    }
}

for (let size = 1; size <= 64; size++) {
    check(`chunk size ${size}`, feed(sample, [size]), expected)
}

for (let round = 0; round < 1000; round++) {
    const sizes = Array.from({ length: 24 }, () => 1 + Math.floor(Math.random() * 40))
    check(`random ${round}`, feed(sample, sizes), expected)
}

// An escape sequence cut by the end of the stream must still come out clean.
check('open tail flushed', feed('tail \x1b[0', [7]), 'tail ')

// The module wide helper keeps working for single stream callers.
check('cleanupOutput', cleanupOutput('\x1b[31mred\x1b[0m'), 'red')

// Bare ESC and CSI split over two pushes.
const split = createOutputCleaner()
check('split csi part 1', split.push('a\x1b['), 'a')
check('split csi part 2', split.push('32mb'), 'b')

if (failures > 0) {
    console.error(`${failures} failure(s)`)
    process.exit(1)
}
console.log('cleaner: all checks passed')
