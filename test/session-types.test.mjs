// Loads the built bundle with the host modules stubbed out to check the session
// type filter and the settings interactions.
//
//   npm run build && npm test
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'

const here = path.dirname(fileURLToPath(import.meta.url))
const bundlePath = path.join(here, '..', 'dist', 'index.js')

let ngModuleMeta = null
const createdPaths = []
const identityDecorator = () => target => target

class TerminalDecorator {
    attach () {}
    detach () {}
}
class TerminalContextMenuItemProvider {}
class ConfigProvider {}
class SettingsTabProvider {}
class ProfilesService {}
class NotificationsService {}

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
    'fs': {
        createWriteStream: target => {
            createdPaths.push(String(target))
            return {
                on: () => {},
                once: () => {},
                write: () => true,
                end: callback => { if (typeof callback === 'function') callback() },
            }
        },
        unlink: (target, callback) => { if (typeof callback === 'function') callback(null) },
        rename: (from, to, callback) => { if (typeof callback === 'function') callback(null) },
    },
    'crypto': crypto,
    'os': os,
    'path': path,
    'ngx-toastr': { ToastrService: class {} },
    'tabby-core': { default: class {}, TabbyCoreModule: class {}, ConfigProvider, ProfilesService, NotificationsService },
    'tabby-electron': { ElectronService: class {}, ElectronHostWindow: class {} },
    'tabby-settings': { SettingsTabProvider },
    'tabby-terminal': { TerminalDecorator, TerminalContextMenuItemProvider },
}

const moduleObj = { exports: {} }
new Function('module', 'exports', 'require', 'setTimeout', fs.readFileSync(bundlePath, 'utf8'))(
    moduleObj, moduleObj.exports, id => {
        if (!(id in stubs)) {
            throw new Error(`bundle required an unstubbed module: ${id}`)
        }
        return stubs[id]
    },
    () => {}, // Skip the decorator's deferred log-file rename.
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
    const config = { store: { saveOutput: { autoSaveDirectory: os.tmpdir(), ...saveOutput } } }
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

    new DecoratorClass(config).attach(tab)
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

// Regression: the auto-save path must be legal on Windows (no ':' from the
// ISO stamp, no other reserved characters). The decorator's createWriteStream
// targets captured above are the exact paths it tried to write.
const winIllegal = /[<>:\"|?*]/
for (const target of createdPaths) {
    const base = path.basename(target)
    if (winIllegal.test(base)) {
        failures++
        console.error(`FAIL windows-illegal log filename: ${base}`)
    }
}
if (createdPaths.length === 0) {
    failures++
    console.error('FAIL no log path was generated')
}
if (failures > 0) {
    console.error(`${failures} failure(s)`)
    process.exit(1)
}
console.log(`windows path check: ${createdPaths.length} generated path(s) clean`)

const settingsProvider = ngModuleMeta.providers.find(p => p.provide === SettingsTabProvider)
const SettingsComponent = new settingsProvider.useClass().getComponentType()
const saveOutput = { autoSave: 'on', sessionTypes: [] }
const saves = []
const notices = []
const errors = []
let failSave = false
const config = {
    store: { saveOutput },
    async save () {
        if (failSave) {
            throw new Error('save failed')
        }
        saves.push([...saveOutput.sessionTypes])
    },
}
const profiles = { getProfiles: async () => [{ type: 'ssh' }, { type: 'serial' }, { type: 'ssh' }] }
const notifications = { info: message => notices.push(message), error: message => errors.push(message) }
const settings = new SettingsComponent(config, undefined, undefined, profiles, notifications)

await settings.ngOnInit()
assert.deepEqual(settings.availableTypes, ['serial', 'ssh'])
await settings.selectAllTypes()
assert.deepEqual(saves, [])
assert.deepEqual(notices, [])

await Promise.all([settings.toggleType('serial'), settings.toggleType('ssh')])
assert.deepEqual(settings.selectedTypes, ['serial', 'ssh'])
await settings.toggleType('ssh')
await settings.toggleType('serial')
assert.deepEqual(settings.selectedTypes, ['serial'])
await settings.selectAllTypes()
assert.deepEqual(settings.selectedTypes, [])
assert.deepEqual(saves, [['serial'], ['serial', 'ssh'], ['serial'], []])
assert.equal(notices.length, saves.length)
assert.ok(notices.every(message => message.includes('Reopen affected tabs')))

failSave = true
await settings.toggleType('serial')
assert.deepEqual(settings.selectedTypes, [])
assert.equal(notices.length, saves.length)
assert.equal(errors.length, 1)

failSave = false
saveOutput.autoSave = 'ssh'
await settings.ngOnInit()
assert.equal(saveOutput.autoSave, 'on')
assert.deepEqual(settings.selectedTypes, ['ssh'])
assert.equal(notices.length, 4)
console.log('session type settings: all checks passed')

// Restored tabs can be hooked as soon as the app opens them, without waiting
// for the decorator's normal attach() at first frontend resize.
{
    const outputSubs = []
    const destroyedSubs = []
    const session = {
        output$: {
            subscribe: cb => {
                outputSubs.push(cb)
                return { unsubscribe: () => outputSubs.splice(outputSubs.indexOf(cb), 1) }
            },
        },
        destroyed$: {
            subscribe: cb => {
                destroyedSubs.push(cb)
                return { unsubscribe: () => destroyedSubs.splice(destroyedSubs.indexOf(cb), 1) }
            },
        },
    }
    const sessionChangedSubs = []
    const tab = {
        profile: { type: 'serial' },
        title: 'serial',
        customTitle: '',
        session: null,
        output$: { subscribe: () => ({ unsubscribe: () => null }) },
        sessionChanged$: {
            subscribe: cb => {
                sessionChangedSubs.push(cb)
                return { unsubscribe: () => sessionChangedSubs.splice(sessionChangedSubs.indexOf(cb), 1) }
            },
        },
    }
    let openTab = null
    const app = {
        tabs: [],
        tabOpened$: { subscribe: cb => { openTab = cb } },
    }
    const config = { store: { saveOutput: { autoSave: 'on', sessionTypes: ['serial'], autoSaveDirectory: os.tmpdir() } } }
    const createdBefore = createdPaths.length
    const Decorator = decoratorProvider.useClass
    const decorator = new Decorator(config, app, undefined, undefined)

    openTab(tab)
    tab.session = session
    sessionChangedSubs.slice().forEach(cb => cb(session))
    if (createdPaths.length !== createdBefore + 1) {
        failures++
        console.error('FAIL restored tab hooked on tabOpened did not start recording')
    }
    if (outputSubs.length !== 1) {
        failures++
        console.error('FAIL restored tab hooked on tabOpened did not subscribe output')
    }

    // The normal decorator attach() later must not start a second recording.
    decorator.attach(tab)
    if (createdPaths.length !== createdBefore + 1) {
        failures++
        console.error('FAIL duplicate recording after normal attach')
    }
    if (failures > 0) {
        console.error(`${failures} failure(s)`)
        process.exit(1)
    }
    console.log('restored tab hook: checks passed')
}
