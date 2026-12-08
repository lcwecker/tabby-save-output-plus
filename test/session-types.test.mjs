// Loads the built bundle with the host modules stubbed out and checks which tabs the
// decorator subscribes to, i.e. the session type filter in shouldSave().
//
//   npm run build && npm test
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'

const here = path.dirname(fileURLToPath(import.meta.url))
const bundlePath = path.join(here, '..', 'dist', 'index.js')

let ngModuleMeta = null
const identityDecorator = () => target => target

class TerminalDecorator {
    attach () {}
    detach () {}
}
class TerminalContextMenuItemProvider {}
class ConfigProvider {}
class SettingsTabProvider {}
class ProfilesService {}

const stubs = {
    '@angular/core': {
        Injectable: identityDecorator,
        Component: identityDecorator,
        NgModule: meta => { ngModuleMeta = meta; return identityDecorator() },
        Input: identityDecorator,
        Output: identityDecorator,
        EventEmitter: class {},
        Inject: identityDecorator,
        Optional: () => undefined,
    },
    '@angular/common': { CommonModule: class {} },
    '@angular/forms': { FormsModule: class {} },
    'fs': fs,
    'os': os,
    'path': path,
    'ngx-toastr': { ToastrService: class {} },
    'tabby-core': { default: class {}, TabbyCoreModule: class {}, ConfigProvider, ProfilesService },
    'tabby-electron': { ElectronService: class {}, ElectronHostWindow: class {} },
    'tabby-settings': { SettingsTabProvider },
    'tabby-terminal': { TerminalDecorator, TerminalContextMenuItemProvider },
}

const moduleObj = { exports: {} }
new Function('module', 'exports', 'require', fs.readFileSync(bundlePath, 'utf8'))(
    moduleObj, moduleObj.exports, id => {
        if (!(id in stubs)) {
            throw new Error(`bundle required an unstubbed module: ${id}`)
        }
        return stubs[id]
    },
)

if (!ngModuleMeta) {
    throw new Error('NgModule metadata not captured')
}
const decoratorProvider = ngModuleMeta.providers.find(p => p.provide === TerminalDecorator)
if (!decoratorProvider) {
    throw new Error('TerminalDecorator provider missing from the NgModule')
}
const DecoratorClass = decoratorProvider.useClass

/** Build a tab stub and report whether the decorator subscribed to its output. */
function attachesTo (saveOutput, profileType) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'save-output-plus-'))
    const config = { store: { saveOutput: { autoSaveDirectory: directory, ...saveOutput } } }
    const subscriptions = []

    const session = {
        output$: { subscribe: cb => subscriptions.push(cb) },
        destroyed$: { subscribe: cb => subscriptions.push(cb) },
    }
    const tab = {
        profile: { type: profileType },
        title: 'test',
        customTitle: '',
        session,
        sessionChanged$: null,
    }

    try {
        new DecoratorClass(config).attach(tab)
    } finally {
        fs.rmSync(directory, { recursive: true, force: true })
    }
    return subscriptions.length > 0
}

const cases = [
    ['nothing selected saves everything', { autoSave: 'on', sessionTypes: [] }, 'serial', true],
    ['selected type is saved', { autoSave: 'on', sessionTypes: ['serial'] }, 'serial', true],
    ['unselected type is skipped', { autoSave: 'on', sessionTypes: ['ssh'] }, 'serial', false],
    ['multiple types', { autoSave: 'on', sessionTypes: ['ssh', 'serial'] }, 'ssh', true],
    ['auto save off wins over the selection', { autoSave: 'off', sessionTypes: ['serial'] }, 'serial', false],
    ['legacy ssh config saves ssh', { autoSave: 'ssh' }, 'ssh', true],
    ['legacy ssh config skips serial', { autoSave: 'ssh' }, 'serial', false],
    ['legacy ssh config with explicit types', { autoSave: 'ssh', sessionTypes: ['serial'] }, 'serial', true],
    ['missing sessionTypes saves everything', { autoSave: 'on' }, 'local', true],
]

let failures = 0
for (const [label, store, profileType, expected] of cases) {
    const actual = attachesTo(store, profileType)
    if (actual !== expected) {
        failures++
        console.error(`FAIL ${label}: expected ${expected}, got ${actual}`)
    }
}

if (failures > 0) {
    console.error(`${failures} failure(s)`)
    process.exit(1)
}
console.log(`session types: ${cases.length} checks passed`)
// The decorator schedules a rename five seconds after a tab opens; leave right away.
process.exit(0)
