export const HYSTERESIS_PX = 12
export const TAB_MIN_WIDTH_PX = 104
export const TAB_MAX_LABEL_PX = 208
export const TAB_COMPACT_CHROME_PX = 32
export const RUNNING_BADGE_EXTRA_PX = 66
export const AWAITING_BADGE_EXTRA_PX = 116
export const DEFAULT_TAB_GAP_PX = 6
export const DEFAULT_MIN_CENTER_GAP_PX = 8
export const DEFAULT_OVERFLOW_BUTTON_WIDTH_PX = 46

export type ActiveTabMetric = {
  readonly runId: string
  readonly awaitingRuling: boolean
  readonly fullWidth: number
  readonly compactWidth: number
  readonly minWidth: number
}

export type SwitcherMeasurements = {
  readonly availableWidth: number
  readonly hasRuns: boolean
  readonly hasFinishedRuns: boolean
  readonly connected: boolean
  readonly urlWidth: number
  readonly activeLabelWidth: number
  readonly connectedLabelWidth: number
  readonly brandTitleWidth: number
  readonly brandIconWidth: number
  readonly brandDividerWidth: number
  readonly historyIconsWidth: number
  readonly rightBaseWidth: number
  readonly emptyLabelWidth: number
  readonly minCenterGap: number
  readonly overflowButtonWidth: number
  readonly tabGap: number
  readonly activeTabs: readonly ActiveTabMetric[]
  readonly selectedRunId: string | null
}

export type SwitcherLayout = {
  readonly stage: number
  readonly showUrl: boolean
  readonly showActiveLabel: boolean
  readonly showConnectedLabel: boolean
  readonly showBrandTitle: boolean
  readonly showBrandIcon: boolean
  readonly showBrandDivider: boolean
  readonly compactBadges: boolean
  readonly showHistoryIcons: boolean
  readonly visibleRunIds: readonly string[]
  readonly overflowRunIds: readonly string[]
}

export function estimateActiveTabMetric(
  runId: string,
  label: string,
  awaitingRuling: boolean,
  measuredLabelWidth?: number,
  measuredFullBadgeWidth?: number,
): ActiveTabMetric {
  const labelPx = Math.min(
    TAB_MAX_LABEL_PX,
    measuredLabelWidth !== undefined && measuredLabelWidth > 0
      ? measuredLabelWidth
      : Math.ceil(label.length * 7),
  )
  const compactWidth = TAB_COMPACT_CHROME_PX + labelPx
  const badgeExtra =
    measuredFullBadgeWidth !== undefined && measuredFullBadgeWidth > 8
      ? measuredFullBadgeWidth - 8
      : awaitingRuling
        ? AWAITING_BADGE_EXTRA_PX
        : RUNNING_BADGE_EXTRA_PX
  const fullWidth = compactWidth + badgeExtra
  const minWidth = Math.min(compactWidth, TAB_MIN_WIDTH_PX)
  return {
    runId,
    awaitingRuling,
    fullWidth,
    compactWidth,
    minWidth,
  }
}

export function createFullSwitcherLayout(
  activeRunIds: readonly string[],
  hasRuns = true,
  hasActiveRuns = activeRunIds.length > 0,
): SwitcherLayout {
  return {
    stage: 0,
    showUrl: true,
    showActiveLabel: true,
    showConnectedLabel: true,
    showBrandTitle: true,
    showBrandIcon: true,
    showBrandDivider: !hasRuns || hasActiveRuns,
    compactBadges: false,
    showHistoryIcons: true,
    visibleRunIds: activeRunIds,
    overflowRunIds: [],
  }
}

function stringListsEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

export function layoutsEqual(a: SwitcherLayout, b: SwitcherLayout): boolean {
  return (
    a.stage === b.stage &&
    a.showUrl === b.showUrl &&
    a.showActiveLabel === b.showActiveLabel &&
    a.showConnectedLabel === b.showConnectedLabel &&
    a.showBrandTitle === b.showBrandTitle &&
    a.showBrandIcon === b.showBrandIcon &&
    a.showBrandDivider === b.showBrandDivider &&
    a.compactBadges === b.compactBadges &&
    a.showHistoryIcons === b.showHistoryIcons &&
    stringListsEqual(a.visibleRunIds, b.visibleRunIds) &&
    stringListsEqual(a.overflowRunIds, b.overflowRunIds)
  )
}

type StageConfig = {
  readonly stage: number
  readonly showUrl: boolean
  readonly showActiveLabel: boolean
  readonly showConnectedLabel: boolean
  readonly showBrandTitle: boolean
  readonly showBrandIcon: boolean
  readonly showBrandDivider: boolean
  readonly compactBadges: boolean
  readonly showHistoryIcons: boolean
  readonly tabMode: "full" | "compact" | "min"
}

function buildStageConfig(stage: number, m: SwitcherMeasurements): StageConfig {
  const hasNavContent = !m.hasRuns || m.activeTabs.length > 0
  return {
    stage,
    showUrl: stage === 0,
    showActiveLabel: stage <= 1,
    showConnectedLabel: stage <= 1 || (!m.connected && stage <= 7),
    showBrandTitle: stage <= 2,
    showBrandIcon: stage <= 5,
    showBrandDivider: hasNavContent && stage <= 2,
    compactBadges: m.activeTabs.length > 0 && stage >= 4,
    showHistoryIcons: stage <= 6,
    tabMode: stage <= 3 ? "full" : stage === 4 ? "compact" : "min",
  }
}

function tabsTotalWidth(widths: readonly number[], gap: number): number {
  if (widths.length === 0) return 0
  let sum = (widths.length - 1) * gap
  for (const width of widths) sum += width
  return sum
}

function stageTabsWidth(config: StageConfig, m: SwitcherMeasurements): number {
  const widths = m.activeTabs.map((tab) =>
    config.tabMode === "full"
      ? tab.fullWidth
      : config.tabMode === "compact"
        ? tab.compactWidth
        : tab.minWidth,
  )
  return tabsTotalWidth(widths, m.tabGap)
}

function stageRightWidth(config: StageConfig, m: SwitcherMeasurements): number {
  return (
    m.rightBaseWidth +
    (config.showHistoryIcons && m.hasFinishedRuns ? m.historyIconsWidth : 0) +
    (config.showConnectedLabel ? m.connectedLabelWidth : 0)
  )
}

function stageCenterGap(m: SwitcherMeasurements): number {
  return m.hasRuns && m.activeTabs.length === 0 ? 0 : m.minCenterGap
}

function stageRequiredWidth(
  config: StageConfig,
  m: SwitcherMeasurements,
): number {
  const brandWidth =
    (config.showBrandIcon ? m.brandIconWidth : 0) +
    (config.showBrandTitle ? m.brandTitleWidth : 0) +
    (config.showUrl ? m.urlWidth : 0) +
    (config.showBrandDivider ? m.brandDividerWidth : 0)
  const navWidth = !m.hasRuns
    ? m.emptyLabelWidth
    : m.activeTabs.length === 0
      ? 0
      : (config.showActiveLabel ? m.activeLabelWidth : 0) +
        stageTabsWidth(config, m)
  return brandWidth + navWidth + stageCenterGap(m) + stageRightWidth(config, m)
}

export function computeSwitcherLayout(
  m: SwitcherMeasurements,
  previous: SwitcherLayout,
): SwitcherLayout {
  const allRunIds = m.activeTabs.map((tab) => tab.runId)
  if (m.availableWidth <= 0) {
    return createFullSwitcherLayout(
      allRunIds,
      m.hasRuns,
      m.activeTabs.length > 0,
    )
  }

  let chosen: StageConfig | null = null
  for (let s = 0; s <= 8; s++) {
    const candidate = buildStageConfig(s, m)
    const threshold =
      stageRequiredWidth(candidate, m) +
      (s < previous.stage ? HYSTERESIS_PX : 0)
    if (m.availableWidth >= threshold) {
      chosen = candidate
      break
    }
  }
  if (chosen === null) {
    chosen = buildStageConfig(m.connected ? 7 : 8, m)
  }

  let visibleRunIds: readonly string[] = allRunIds
  let overflowRunIds: readonly string[] = []

  if (chosen.stage >= 7 && m.activeTabs.length >= 2) {
    const navBudget =
      m.availableWidth - stageRightWidth(chosen, m) - stageCenterGap(m)
    const allMinWidth = tabsTotalWidth(
      m.activeTabs.map((tab) => tab.minWidth),
      m.tabGap,
    )
    const wasOverflowing = previous.overflowRunIds.length > 0
    if (allMinWidth + (wasOverflowing ? HYSTERESIS_PX : 0) > navBudget) {
      const tabsBudget = Math.max(
        0,
        navBudget - m.overflowButtonWidth - m.tabGap,
      )
      const prioritized = m.activeTabs
        .map((tab, index) => ({
          tab,
          index,
          priority:
            tab.runId === m.selectedRunId ? 0 : tab.awaitingRuling ? 1 : 2,
        }))
        .sort((a, b) => a.priority - b.priority || a.index - b.index)

      const visibleSet = new Set<string>()
      let usedWidth = 0
      for (const [position, entry] of prioritized.entries()) {
        if (position === 0) {
          visibleSet.add(entry.tab.runId)
          usedWidth = entry.tab.minWidth
          continue
        }
        const needed = m.tabGap + entry.tab.minWidth
        if (usedWidth + needed <= tabsBudget) {
          visibleSet.add(entry.tab.runId)
          usedWidth += needed
        }
      }

      visibleRunIds = m.activeTabs
        .filter((tab) => visibleSet.has(tab.runId))
        .map((tab) => tab.runId)
      overflowRunIds = m.activeTabs
        .filter((tab) => !visibleSet.has(tab.runId))
        .map((tab) => tab.runId)
    }
  }

  return {
    stage: chosen.stage,
    showUrl: chosen.showUrl,
    showActiveLabel: chosen.showActiveLabel,
    showConnectedLabel: chosen.showConnectedLabel,
    showBrandTitle: chosen.showBrandTitle,
    showBrandIcon: chosen.showBrandIcon,
    showBrandDivider: chosen.showBrandDivider,
    compactBadges: chosen.compactBadges,
    showHistoryIcons: chosen.showHistoryIcons,
    visibleRunIds,
    overflowRunIds,
  }
}
