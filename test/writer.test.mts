// Direct source test for the async log writer: runs src/logWriter.ts via tsx
// against real temp files. Covers the enqueue-only push contract, split
// sequences through the queue, backpressure, close idempotency and the
// error path.
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createLogWriter } from '../src/logWriter.ts'

let failures = 0
function check (name: string, actual: unknown, expected: unknown): void {
    if (actual !== expected) {
        failures++
        console.error(`FAIL ${name}: actual=${JSON.stringify(String(actual).slice(0, 80))} expected=${JSON.stringify(String(expected).slice(0, 80))}`)
    }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'save-output-writer-'))
const filePath = (name: string): string => path.join(tmp, name)
const read = (p: string): string => fs.readFileSync(p, 'utf8')

// 1) Async ordering: push returns instantly, nothing written synchronously.
{
    const p = filePath('a.txt')
    let errMsg: string | null = null
    const w = createLogWriter(fs.createWriteStream(p), e => { errMsg = e.message }, { fsyncIntervalMs: 0 })
    const t0 = Date.now()
    for (let i = 0; i < 20000; i++) {
        w.push('x'.repeat(100))
    }
    const pushMs = Date.now() - t0
    const syncContent = fs.existsSync(p) ? read(p) : '<not-created>'
    const total = await w.close()
    check('burst close total', total, 20000 * 100)
    check('burst file content', read(p).length, 20000 * 100)
    check('burst no sync write', syncContent === '<not-created>' || syncContent.length === 0, true)
    check('burst push+close fast enough (<5s)', pushMs < 5000, true)
    console.log(`burst: pushMs=${pushMs} total=${total} err=${errMsg}`)
}

// 2) Split ANSI across chunks through push(): cleaner state preserved async.
{
    const p = filePath('b.txt')
    const w = createLogWriter(fs.createWriteStream(p), () => {}, { fsyncIntervalMs: 0 })
    const sample = '\x1b[32mgreen\x1b[0m\n\x1b[38:2::255:0:0mcolon\n\x1b_Gi=31;secret\x1b\\apc\n'
    for (let i = 0; i < sample.length; i++) {
        w.push(sample[i] as string)
    }
    const total = await w.close()
    check('split content', read(p), 'green\ncolon\napc\n')
    check('split total', total, 'green\ncolon\napc\n'.length)
}

// 3) Backpressure: tiny highWaterMark, feed more than buffer, must still land intact once drained.
{
    const p = filePath('c.txt')
    const w = createLogWriter(fs.createWriteStream(p, { highWaterMark: 1 }), () => {}, { fsyncIntervalMs: 0 })
    const big = 'y'.repeat(50000) + '\n'
    for (let i = 0; i < big.length; i += 113) {
        w.push(big.slice(i, i + 113))
    }
    await w.close()
    check('backpressure content len', read(p).length, big.length)
    check('backpressure content ok', read(p) === big, true)
}

// 4) close() is idempotent and push after close is a no-op.
{
    const p = filePath('d.txt')
    const w = createLogWriter(fs.createWriteStream(p), () => {}, { fsyncIntervalMs: 0 })
    w.push('hello\x1b[31mred\x1b[0m\n')
    const [t1, t2] = await Promise.all([w.close(), w.close()])
    w.push('late\n')
    const t3 = await w.close()
    check('idempotent close total', t1, 'hellored\n'.length)
    check('idempotent close same', t2 === t1 && t3 === t1, true)
    check('push-after-close ignored', read(p), 'hellored\n')
}

// 5) Stream error: directory does not exist.
{
    const p = path.join(tmp, 'no-such-dir', 'x.txt')
    let errors = 0
    const w = createLogWriter(fs.createWriteStream(p), () => { errors++ }, { fsyncIntervalMs: 0 })
    w.push('data\n')
    const total = await w.close()
    check('error path reports once', errors, 1)
    check('error path total is number', typeof total === 'number', true)
    console.log(`error path: total=${total} errors=${errors}`)
}

// 6) Empty writer: close resolves 0, file exists and is empty.
{
    const p = filePath('e.txt')
    const w = createLogWriter(fs.createWriteStream(p), () => {}, { fsyncIntervalMs: 0 })
    const total = await w.close()
    check('empty total', total, 0)
    check('empty file', read(p), '')
}

// 7) bytesWritten reflects cleaned length only.
{
    const p = filePath('f.txt')
    const w = createLogWriter(fs.createWriteStream(p), () => {}, { fsyncIntervalMs: 0 })
    w.push('\x1b[32mab\x1b[0m\x1b]0;title\x07cd\n')
    const total = await w.close()
    check('bytesWritten/content', read(p), 'abcd\n')
    check('bytesWritten total', total, 5)
    check('bytesWritten prop', w.bytesWritten, 5)
}

// 8) A later drain can still edit the previous chunk's unterminated line.
{
    const p = filePath('edits.txt')
    const w = createLogWriter(fs.createWriteStream(p), error => { throw error }, { fsyncIntervalMs: 0 })
    const tick = (): Promise<void> => new Promise(resolve => setImmediate(resolve))
    w.push('first\r\nroot@hub:~# helo')
    await tick()
    check('only complete lines written', w.bytesWritten, 'first\r\n'.length)
    w.push('\b ')
    await tick()
    w.push('\blo\r\nab中\b\b\x1b[')
    await tick()
    w.push('Kd')
    const expected = 'first\r\nroot@hub:~# hello\r\nabd'
    check('edited close total', await w.close(), expected.length)
    check('cross-drain edits and final partial line', read(p), expected)
}

// 9) Long lines release a prefix and retain an editable, Unicode-safe tail.
{
    const p = filePath('long.txt')
    const w = createLogWriter(fs.createWriteStream(p), error => { throw error }, { fsyncIntervalMs: 0 })
    // Align the nominal split with the low surrogate of an emoji.
    const prefix = '中🙂'.repeat(10000) + 'zz'
    w.push(prefix + 'X')
    await new Promise(resolve => setImmediate(resolve))
    check('long line prefix written', w.bytesWritten > 0 && w.bytesWritten < prefix.length, true)
    w.push('\bY\n')
    await w.close()
    check('long line edit', read(p), prefix + 'Y\n')
}

fs.rmSync(tmp, { recursive: true, force: true })
console.log(failures === 0 ? 'writer: all checks passed' : `writer: ${failures} failure(s)`)
process.exit(failures ? 1 : 0)
