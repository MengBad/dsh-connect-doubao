import {
  DOUBAO_PROVIDER,
  DOUBAO_PROVIDER_DISPLAY_NAME,
  DOUBAO_SETTINGS_NS,
  DOUBAO_USAGE_PATH,
} from './contract'
import { DoubaoCard } from './DoubaoCard'
import { ComposerCreditsGate, DoubaoTurnCredits } from './ComposerCredits'
import { DoubaoModelLabel, DOUBAO_PROVIDER_IDS, MODEL_LABEL_PRIORITY, modelLabelState, publishModelLabelState, registerDoubaoModelLabel } from './ModelLabel'
import { locales } from './locales'
import { PluginIcon } from './icon'
import { ensureStyles } from './styles'
import { resolveRequestUrl } from './request-url'

export const name = 'dsh-connect-doubao-client'
export const inject = ['slots', 'locale']

const SETTINGS_SECTION_ID = 'dsh-connect-doubao'
const MAIN_PANEL_ID = 'dsh-connect-doubao'
const SETTINGS_NAMESPACE_CANDIDATES = [DOUBAO_SETTINGS_NS, 'include:dsh-connect-doubao']

function unwrap(value: unknown): any {
  let current = value
  for (let i = 0; i < 8 && current && typeof current === 'object' && typeof (current as any).get === 'function'; i += 1) {
    current = (current as any).get()
  }
  return current
}

export function apply(ctx: any): void {
  try {
    ctx.effect(() => ctx.locale.register('settings.doubao', { zh: locales.zh, en: locales.en }), 'dsh-connect-doubao: settings copy')
    const t = ctx.locale.bind('settings.doubao')
    const softGet = (key: string) => ctx.get?.(key)

    ensureStyles()

    const openSettingsSection = () => {
      const navigation = softGet('pluginNavigation')
      if (navigation && typeof navigation.openBundle === 'function') {
        try { navigation.openBundle('dsh-connect-doubao') } catch {}
      }
    }

    const backToConversation = () => {
      const layout = softGet('layout')
      if (layout && typeof layout.selectPanel === 'function') layout.selectPanel(null)
    }

    const wantedListeners = new Set<() => void>()
    let sidebarPanelWanted = false
    const isSidebarPanelWanted = () => sidebarPanelWanted
    const setSidebarPanelWanted = (next: boolean) => {
      if (sidebarPanelWanted === next) return
      sidebarPanelWanted = next
      for (const listener of [...wantedListeners]) { try { listener() } catch {} }
    }

    let settingsScope: any

    const registerSettingsSection = () => {
      try {
        return ctx.slots.inject('settings.section', () => {
          const disposers: Array<() => void> = []
          const injectProps = () => settingsScope === undefined
            ? { t, surface: 'settings' }
            : { t, settingsScope, surface: 'settings' }
          disposers.push(ctx.slots.register({
            name: 'settings.section',
            id: SETTINGS_SECTION_ID,
            order: 35,
            label: () => t('nav.panel'),
            locale: 'settings.doubao',
            inject: injectProps,
          }, DoubaoCard))
          try {
            const iconInject = ctx.slots.inject('settings.section.icon', () => {
              const dispose = ctx.slots.register({
                name: 'settings.section.icon',
                id: SETTINGS_SECTION_ID,
                locale: 'settings.doubao',
              }, (iconProps: any) => (
                <PluginIcon
                  size={typeof iconProps?.size === 'number' ? iconProps.size : 16}
                  className="dsm-doubao-nav-icon"
                  style={{ display: 'block', opacity: iconProps?.active === false ? 0.75 : 1 }}
                />
              ))
              disposers.push(dispose)
              return dispose
            })
            if (typeof iconInject === 'function') disposers.push(iconInject)
          } catch (error) {
            console.error('[dsh-connect-doubao] settings nav icon failed to register (page unaffected):', error)
          }
          return () => { for (const dispose of disposers) { try { dispose() } catch {} } }
        })
      } catch (error) {
        console.error('[dsh-connect-doubao] settings section failed to register (host provider unaffected):', error)
        return undefined
      }
    }

    const registerComposerCredits = () => {
      try {
        return ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
          name: 'conversation.input.right',
          id: 'dsh-connect-doubao-composer-credits',
          order: 4,
          locale: 'settings.doubao',
          inject: () => ({
            t,
            position: 'composer',
            ...(settingsScope === undefined ? {} : { settingsScope }),
            onOpenSettings: openSettingsSection,
            useProjection: (key: string) => softGet(key),
          }),
        }, ComposerCreditsGate))
      } catch (error) {
        console.error('[dsh-connect-doubao] composer credits slot failed to register (host provider unaffected):', error)
        return undefined
      }
    }

    const registerStatsCredits = () => {
      try {
        return ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'dsh-connect-doubao-stats-credits',
          order: 10,
          locale: 'settings.doubao',
          inject: () => ({
            t,
            position: 'stats',
            ...(settingsScope === undefined ? {} : { settingsScope }),
            onOpenSettings: openSettingsSection,
            useProjection: (key: string) => softGet(key),
          }),
        }, ComposerCreditsGate))
      } catch (error) {
        console.error('[dsh-connect-doubao] stats credits slot failed to register (host provider unaffected):', error)
        return undefined
      }
    }

    const registerTurnCredits = () => {
      try {
        return ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
          name: 'conversation.chat.assistant-actions',
          id: 'dsh-connect-doubao-turn-credits',
          order: 35,
          locale: 'settings.doubao',
          inject: () => ({ t }),
        }, DoubaoTurnCredits))
      } catch (error) {
        console.error('[dsh-connect-doubao] turn credits slot failed to register (host provider unaffected):', error)
        return undefined
      }
    }

    const registerQuotaNotice = () => {
      const decline = () => false
      try {
        return ctx.slots.inject('shell.quota-notice', () => ctx.slots.register({
          name: 'shell.quota-notice',
          locale: 'settings.doubao',
          select: decline,
          inject: () => ({ t }),
        }, () => null))
      } catch (error) {
        console.error('[dsh-connect-doubao] quota notice slot failed to register (host provider unaffected):', error)
        return undefined
      }
    }

    const registerModelLabel = () => {
      modelLabelState.askedAt = Date.now()
      return registerDoubaoModelLabel(ctx.slots, DoubaoModelLabel)
    }

    const registerMainPage = () => {
      try {
        return ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: MAIN_PANEL_ID,
          locale: 'settings.doubao',
          inject: () => settingsScope === undefined
            ? { t, surface: 'page', backToConversation, setSidebarPanelWanted }
            : { t, settingsScope, surface: 'page', backToConversation, setSidebarPanelWanted },
        }, DoubaoCard))
      } catch (error) {
        console.error('[dsh-connect-doubao] full page failed to register (host provider unaffected):', error)
        return undefined
      }
    }

    const registerPanelRow = () => {
      const disposers: Array<() => void> = []
      try {
        disposers.push(ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: MAIN_PANEL_ID,
          order: 2,
          label: () => t('nav.panel'),
          locale: 'settings.doubao',
        }, (iconProps: any) => (
          <PluginIcon className="dsm-doubao-panel-icon" size={typeof iconProps?.size === 'number' && iconProps.size > 0 ? iconProps.size : 16} />
        ))))
      } catch (error) {
        console.error('[dsh-connect-doubao] sidebar panel row failed to register (host provider unaffected):', error)
      }
      return disposers
    }

    let panelDisposers: Array<() => void> = []
    const syncPanelRegistration = () => {
      for (const dispose of panelDisposers) { try { dispose() } catch {} }
      panelDisposers = []
      if (!isSidebarPanelWanted()) return
      panelDisposers = registerPanelRow()
    }

    const registerAllSlots = () => [
      registerTurnCredits(),
      registerSettingsSection(),
      registerComposerCredits(),
      registerStatsCredits(),
      registerQuotaNotice(),
      (() => { const dispose = registerModelLabel(); modelLabelState.dispose = dispose; return dispose })(),
      registerMainPage(),
    ].filter((dispose): dispose is () => void => typeof dispose === 'function')

    let liveDisposers: Array<() => void> = []
    const rebindSlots = () => {
      for (const dispose of liveDisposers) { try { dispose() } catch {} }
      liveDisposers = []
      modelLabelState.rebinds = (modelLabelState.rebinds ?? 0) + 1
      liveDisposers = registerAllSlots()
      publishModelLabelState()
      syncPanelRegistration()
    }

    const forms = softGet('configForms')
    const bindSettingsScope = () => {
      if (!forms || typeof forms.whileServed !== 'function') {
        settingsScope = forms?.get(DOUBAO_SETTINGS_NS)
        liveDisposers = registerAllSlots()
        syncPanelRegistration()
        return
      }
      ctx.effect(() => forms.whileServed(SETTINGS_NAMESPACE_CANDIDATES, (served: Set<string>) => {
        const ns = SETTINGS_NAMESPACE_CANDIDATES.find((candidate) => served.has(candidate))
          ?? [...served].find((entry) => /doubao/i.test(entry))
        settingsScope = ns === undefined ? undefined : forms.get(ns)
        rebindSlots()
        return () => {
          for (const dispose of liveDisposers) { try { dispose() } catch {} }
          liveDisposers = []
          for (const dispose of panelDisposers) { try { dispose() } catch {} }
          panelDisposers = []
        }
      }), 'dsh-connect-doubao: settings namespace binding')
      rebindSlots()
    }
    bindSettingsScope()

    ctx.effect(() => {
      wantedListeners.add(syncPanelRegistration)
      return () => { wantedListeners.delete(syncPanelRegistration) }
    }, 'dsh-connect-doubao: sidebar panel opt-in')

    void (async () => {
      try {
        const response = await fetch(resolveRequestUrl(`${DOUBAO_USAGE_PATH}?detail=fast`), { headers: { accept: 'application/json' }, credentials: 'same-origin' })
        if (!response.ok) return
        const body = await response.json()
        if (body?.sidebarPanelEnabled === true) setSidebarPanelWanted(true)
        else if (unwrap(body)?.sidebarPanelEnabled === true) setSidebarPanelWanted(true)
      } catch {}
    })()
  } catch (error) {
    console.error('[dsh-connect-doubao] client card failed to load (host provider unaffected):', error)
  }
}

export { DoubaoCard, ComposerCreditsGate, DoubaoTurnCredits, DoubaoModelLabel, PluginIcon }
export { resolveRequestUrl, DOUBAO_PROVIDER, DOUBAO_PROVIDER_DISPLAY_NAME, MODEL_LABEL_PRIORITY, DOUBAO_PROVIDER_IDS }
