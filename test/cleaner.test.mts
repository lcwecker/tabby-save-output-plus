// Direct source tests for ANSI cleaning and shell edits across arbitrary reads.
// Covers every escape family at arbitrary chunk boundaries, including the
// sequences that used to leak or drop text (colon sub-parameters, string
// sequences, 8-bit CSI, nF, over-long OSC overflow).
import { createLogCleaner, createOutputCleaner, cleanupOutput } from '../src/util.ts'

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

function feed (text: string, sizes: number[]): string {
    const cleaner = createLogCleaner()
    let out = ''
    let offset = 0
    let i = 0
    while (offset < text.length) {
        const size = sizes[i++ % sizes.length] as number
        out += cleaner.push(text.slice(offset, offset + size))
        offset += size
    }
    return out + cleaner.flush()
}

let failures = 0
function check (name: string, actual: string, wanted: string): void {
    if (actual !== wanted) {
        failures++
        console.error(`FAIL ${name}`)
        console.error(`  wanted: ${JSON.stringify(wanted.slice(0, 120))} (len ${wanted.length})`)
        console.error(`  actual: ${JSON.stringify(actual.slice(0, 120))} (len ${actual.length})`)
    }
}

const cases: Array<[string, string, string]> = [
    ['shipped sample', sample, expected],
    ['colon CSI sub-params', 'ab\x1b[38:2::255:0:0mcd\n', 'abcd\n'],
    ['colon CSI + long text', 'ab\x1b[38:2::255:0:0m' + 'x'.repeat(300) + '\n', 'ab' + 'x'.repeat(300) + '\n'],
    ['private < CSI', 'ab\x1b[>4;1mcd\n', 'abcd\n'],
    ['CSI intermediate space', 'ab\x1b[1 qcd\n', 'abcd\n'],
    ['CSI colon at EOS', 'ab\x1b[38:2', 'ab'],
    ['8-bit CSI', 'ab\x9b32mcd\n', 'abcd\n'],
    ['8-bit CSI REP', 'ab\x9b2bcd\n', 'abcd\n'],
    ['APC string', 'ab\x1b_Gi=31;secret-payload\x1b\\cd\n', 'abcd\n'],
    ['DCS string', 'ab\x1bPz$rg\x1b\\cd\n', 'abcd\n'],
    ['PM string', 'ab\x1b^privacy\x1b\\cd\n', 'abcd\n'],
    ['SOS string', 'ab\x1bXpayload\x1b\\cd\n', 'abcd\n'],
    ['OSC BEL', 'ab\x1b]0;title\x07cd\n', 'abcd\n'],
    ['OSC hyperlink', 'ab\x1b]8;;http://example.com\x07link\x1b]8;;\x07cd\n', 'ablinkcd\n'],
    ['nF charset ESC(B', 'ab\x1b(Bcd\n', 'abcd\n'],
    ['nF ESC#8', 'ab\x1b#8cd\n', 'abcd\n'],
    ['two-char ESC=B', 'ab\x1b=Bcd\n', 'abBcd\n'],
    ['long OSC overflow BEL', 'x\x1b]0;' + 'y'.repeat(300) + '\x07z\n', 'xz\n'],
    ['long OSC ST', 'x\x1b]0;' + 'y'.repeat(300) + '\x1b\\z\n', 'xz\n'],
    ['long APC overflow', 'x\x1b_' + 'y'.repeat(300) + '\x1b\\z\n', 'xz\n'],
    ['long DCS overflow', 'x\x1bP' + 'y'.repeat(300) + '\x1b\\z\n', 'xz\n'],
    ['bare ESC at EOS', 'ab\x1b', 'ab'],
    ['misc C0 kept', 'a\tb\x07c\rd\n', 'a\tb\x07c\rd\n'],
    ['BS overwrite', 'abc\bd\r\n', 'abd\r\n'],
    ['BS moves left only', 'abc\b\n', 'abc\n'],
    ['overwrite within line', 'abcd\b\bZ\n', 'abZd\n'],
    ['readline delete within line', 'abcd\b\b\x1b[1Pd\b\n', 'abd\n'],
    ['erase last char', 'abc\b \b\r\n', 'ab\r\n'],
    ['erase then type', 'helo\b \blo\r\n', 'hello\r\n'],
    ['repeated erase', 'abc\b \b\b \b', 'a'],
    ['fully erased partial line', 'x\b \b', ''],
    ['erase at start', '\b \babc\n', 'abc\n'],
    ['erase to end', 'abc\b\x1b[Kd', 'abd'],
    ['explicit erase to end', 'abc\b\b\x1b[0K\n', 'a\n'],
    ['8-bit erase', 'abc\b\x9bK\n', 'ab\n'],
    ['coloured edit', '\x1b[32mabc\x1b[0m\b\x1b[K\x1b[34md\x1b[0m\n', 'abd\n'],
    ['wide erase', 'ab中\b\b  \b\bd\n', 'abd\n'],
    ['wide erase to end', 'ab中\b\b\x1b[Kd\n', 'abd\n'],
    ['wide overwrite', 'ab中\b\b文\n', 'ab文\n'],
    ['surrogate pair erase', 'ab🙂\b\b\x1b[Kd\n', 'abd\n'],
    ['combining mark erase', 'abe\u0301\b\x1b[K\n', 'ab\n'],
    ['cursor stays on line', 'first\r\n\b\bnext\n\b', 'first\r\nnext\n'],
    ['preserve trailing spaces', 'ab  x\b \b\r\nend  ', 'ab  \r\nend  '],
    ['ignore edits in OSC', 'abc\x1b]0;\b \b\x07d\n', 'abcd\n'],
    ['erase before incomplete CSI at close', 'abc\b \b\x1b[3', 'ab'],
]

for (const [name, input, wanted] of cases) {
    check(`${name} [whole]`, cleanupOutput(input), wanted)
    for (const size of [1, 2, 3, 5, 7, 16, 64]) {
        check(`${name} [chunk=${size}]`, feed(input, [size]), wanted)
    }
    let seed = 42
    const rand = (): number => {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff
        return seed
    }
    for (let round = 0; round < 200; round++) {
        const sizes = Array.from({ length: 16 }, () => 1 + (rand() % 40))
        check(`${name} [rand${round}]`, feed(input, sizes), wanted)
    }
}

// One-off helper still strips a complete sequence.
check('cleanupOutput', cleanupOutput('\x1b[31mred\x1b[0m'), 'red')

// Concurrent recordings keep their cursors and unfinished escape sequences separate.
const first = createLogCleaner()
const second = createLogCleaner()
check('first pending', first.push('abc\b\x1b['), '')
check('second pending', second.push('123\b '), '')
check('first complete', first.push('K!\n'), 'ab!\n')
check('second complete', second.push('\b') + second.flush(), '12')
check('repeated flush', second.flush(), '')

// The ANSI-only cleaner still emits text as soon as its escapes are complete.
const split = createOutputCleaner()
check('split csi part 1', split.push('a\x1b['), 'a')
check('split csi part 2', split.push('32mb'), 'b')

if (failures > 0) {
    console.error(`${failures} failure(s)`)
    process.exit(1)
}
console.log(`cleaner: ${cases.length} cases x (whole + 7 fixed + 200 random) passed`)
